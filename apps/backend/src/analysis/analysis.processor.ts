import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";
import { ACTIVE_STATUSES, AnalysisJob, JobStatus } from "./entities/analysis-job.entity";
import { TrackAnalysis } from "./entities/track-analysis.entity";
import {
    AiWorkerClient,
    FingerprintResult,
    Themes,
    WorkerAnalysisResult,
    WorkerError,
} from "../ai-worker/ai-worker.client";
import { ModelsService } from "../models/models.service";
import { UsersService } from "../users/users.service";
import { JobEvents } from "./job-events";
import { PushService } from "./push.service";
import { z } from "zod";
import { isRecord } from "../common/types/narrowing";
import { returnedRows } from "../common/types/sql";

const STALE_PROCESSING_MS = 15 * 60_000;
const STALE_SWEEP_MS = 60_000;
export const MAX_JOB_ATTEMPTS = 3;
const MAX_ERROR_LENGTH = 2000;

/**
 * Failed jobs keep their audio fragment so they can be retried, but failures do not count toward the
 * monthly limit. Without a bound, a user could fill the database by uploading files that always fail.
 * Only the newest few failed fragments per user are kept, and none older than FAILED_PAYLOAD_TTL_MS.
 */
export const FAILED_PAYLOADS_KEPT_PER_USER = 10;
export const FAILED_PAYLOAD_TTL_MS = 24 * 60 * 60_000;
const FAILED_PAYLOAD_SWEEP_MS = 60 * 60_000;

type StoredResult = TrackAnalysis["result"];

/** Lyrics whose themes were left for the second stage (`themes` is null until then). */
function lyricsWithoutThemes({ result }: TrackAnalysis): string | null {
    return result.themes === null && typeof result.lyrics === "string" ? result.lyrics : null;
}

/** The stored result with its themes, which are also tags unless another tag has the same label. */
export function withThemes(result: StoredResult, themes: Themes): StoredResult {
    const tags: unknown[] = Array.isArray(result.tags) ? result.tags : [];
    const labels = new Set(tags.map((tag) => (isRecord(tag) ? tag.label : undefined)));
    const added = themes
        .filter((theme) => !labels.has(theme.label))
        .map((theme) => ({ ...theme, category: "theme" }));
    return { ...result, themes, tags: [...tags, ...added] };
}

/**
 * In-process consumer of the Postgres-backed analysis queue.
 * Jobs are claimed with FOR UPDATE SKIP LOCKED, so several backend instances can run safely.
 */
@Injectable()
export class AnalysisProcessor implements OnModuleInit, OnModuleDestroy {
    private readonly logger = new Logger(AnalysisProcessor.name);
    private timer: NodeJS.Timeout | null = null;
    private staleTimer: NodeJS.Timeout | null = null;
    private sweepTimer: NodeJS.Timeout | null = null;
    private inFlight = 0;
    private ticking = false;
    private readonly concurrency: number;
    private readonly pollIntervalMs: number;
    private readonly enabled: boolean;

    constructor(
        @InjectRepository(AnalysisJob)
        private readonly jobs: Repository<AnalysisJob>,
        @InjectRepository(TrackAnalysis)
        private readonly analyses: Repository<TrackAnalysis>,
        private readonly worker: AiWorkerClient,
        private readonly modelsService: ModelsService,
        private readonly usersService: UsersService,
        private readonly push: PushService,
        private readonly events: JobEvents,
        private readonly dataSource: DataSource,
        config: ConfigService
    ) {
        this.concurrency = config.get<number>("ANALYSIS_CONCURRENCY", 2);
        this.pollIntervalMs = config.get<number>("ANALYSIS_POLL_INTERVAL_MS", 1000);
        this.enabled = config.get<boolean>("ANALYSIS_PROCESSOR_ENABLED", true);
    }

    async onModuleInit(): Promise<void> {
        if (!this.enabled) return;
        await this.requeueStale();
        await this.dropExpiredFailedPayloads();
        this.timer = setInterval(() => void this.tick(), this.pollIntervalMs);
        this.staleTimer = setInterval(() => void this.requeueStale(), STALE_SWEEP_MS);
        this.sweepTimer = setInterval(
            () => void this.dropExpiredFailedPayloads(),
            FAILED_PAYLOAD_SWEEP_MS
        );
    }

    onModuleDestroy(): void {
        if (this.timer) clearInterval(this.timer);
        if (this.staleTimer) clearInterval(this.staleTimer);
        if (this.sweepTimer) clearInterval(this.sweepTimer);
        this.timer = null;
        this.staleTimer = null;
        this.sweepTimer = null;
    }

    /** Frees the audio of failed jobs older than FAILED_PAYLOAD_TTL_MS (they can no longer be retried). */
    private async dropExpiredFailedPayloads(): Promise<void> {
        try {
            await this.dataSource.query(
                `UPDATE analysis_jobs SET payload = NULL
                 WHERE status = 'failed' AND payload IS NOT NULL
                   AND finished_at < now() - ($1 || ' milliseconds')::interval`,
                [String(FAILED_PAYLOAD_TTL_MS)]
            );
        } catch (error) {
            this.logger.warn(`Failed-payload cleanup failed: ${String(error)}`);
        }
    }

    /** Keeps the audio of only the user's newest FAILED_PAYLOADS_KEPT_PER_USER failed jobs. */
    private async dropExcessFailedPayloads(userId: string): Promise<void> {
        try {
            await this.dataSource.query(
                `UPDATE analysis_jobs SET payload = NULL
                 WHERE user_id = $1 AND status = 'failed' AND payload IS NOT NULL
                   AND id NOT IN (
                       SELECT id FROM analysis_jobs
                       WHERE user_id = $1 AND status = 'failed' AND payload IS NOT NULL
                       ORDER BY finished_at DESC NULLS LAST
                       LIMIT $2
                   )`,
                [userId, FAILED_PAYLOADS_KEPT_PER_USER]
            );
        } catch (error) {
            this.logger.warn(`Failed-payload cleanup failed: ${String(error)}`);
        }
    }

    /** Jobs left in "processing" by a crashed instance go back to the queue (up to MAX_JOB_ATTEMPTS). */
    async requeueStale(): Promise<void> {
        try {
            const timedOut: unknown = await this.dataSource.query(
                `UPDATE analysis_jobs
                 SET status = 'failed',
                     error = 'Analysis timed out after repeated attempts',
                     finished_at = now()
                 WHERE status = 'processing'
                   AND attempts >= $2
                   AND started_at < now() - ($1 || ' milliseconds')::interval
                 RETURNING id, user_id`,
                [String(STALE_PROCESSING_MS), MAX_JOB_ATTEMPTS]
            );
            const row = z.object({ id: z.string(), user_id: z.string() });
            for (const job of returnedRows(timedOut, row)) {
                this.events.publish(job.user_id, job.id);
            }
            await this.dataSource.query(
                `UPDATE analysis_jobs SET status = 'queued', started_at = NULL
                 WHERE status = 'processing'
                   AND attempts < $2
                   AND started_at < now() - ($1 || ' milliseconds')::interval`,
                [String(STALE_PROCESSING_MS), MAX_JOB_ATTEMPTS]
            );
        } catch (error) {
            this.logger.warn(`Stale-job requeue failed: ${String(error)}`);
        }
    }

    async tick(): Promise<void> {
        if (this.ticking) return;
        this.ticking = true;
        try {
            const free = this.concurrency - this.inFlight;
            if (free <= 0) return;
            const claimed = await this.claim(free);
            for (const id of claimed) {
                this.inFlight++;
                void this.process(id)
                    .catch((error: unknown) =>
                        this.logger.error(`Unexpected error in job ${id}: ${String(error)}`)
                    )
                    .finally(() => this.inFlight--);
            }
        } catch (error) {
            this.logger.error(`Queue tick failed: ${String(error)}`);
        } finally {
            this.ticking = false;
        }
    }

    private async claim(limit: number): Promise<string[]> {
        const rows: unknown = await this.dataSource.query(
            `UPDATE analysis_jobs SET status = 'processing', started_at = now(), attempts = attempts + 1
             WHERE id IN (
                SELECT id FROM analysis_jobs WHERE status = 'queued'
                ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED
             )
             RETURNING id`,
            [limit]
        );
        return returnedRows(rows, z.object({ id: z.string() })).map((r) => r.id);
    }

    /** Processes one claimed job. Public for tests. */
    async process(jobId: string): Promise<void> {
        let job: AnalysisJob | null;
        try {
            job = await this.jobs
                .createQueryBuilder("j")
                .addSelect("j.payload")
                .where("j.id = :jobId", { jobId })
                .getOne();
        } catch (error) {
            this.logger.error(`Could not load job ${jobId}: ${String(error)}`);
            return;
        }
        if (!job) return;
        if (!job.payload) {
            await this.fail(job, "Audio fragment is missing");
            return;
        }
        this.events.publish(job.userId, job.id);

        const started = Date.now();
        try {
            let modelVersion = await this.modelsService.getActiveVersion();
            const fp = await this.worker.fingerprint(job.payload, job.filename);

            let analysis = job.force
                ? null
                : await this.analyses.findOne({
                      where: { fingerprint: fp.fingerprint, modelVersion },
                  });
            const fromCache = !!analysis;

            if (!analysis) {
                const analysed = await this.analyzeWithRestore(job, job.payload, fp, modelVersion);
                modelVersion = analysed.modelVersion;
                analysis = await this.storeResult(fp.fingerprint, modelVersion, analysed.result);
            }

            const outcome = {
                fromCache,
                // A job resumed after a restart finds its own first stage in the cache.
                countsTowardLimit: job.countsTowardLimit || !fromCache,
                fingerprint: fp.fingerprint,
                analysisId: analysis.id,
                modelVersion,
            };
            const unread = lyricsWithoutThemes(analysis);
            if (unread) {
                // Everything but the themes is ready: the app shows it while they are worked out.
                await this.jobs.update(job.id, outcome);
                this.events.publish(job.userId, job.id);
                await this.addThemes(analysis, unread);
            }

            await this.jobs.update(job.id, {
                ...outcome,
                status: JobStatus.Done,
                error: null,
                payload: null,
                durationMs: Date.now() - started,
                finishedAt: new Date(),
            });
            this.events.publish(job.userId, job.id);
            this.logger.log(
                `Job ${job.id} done (${fromCache ? "cache" : "analysed"}) in ${Date.now() - started} ms`
            );
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.logger.warn(`Job ${job.id} failed: ${message}`);
            await this.fail(job, message, Date.now() - started);
            await this.dropExcessFailedPayloads(job.userId);
        }

        await this.notifyIfQueueEmpty(job.userId);
    }

    /**
     * Analyses with `modelVersion`; when the worker lost it (e.g. redeploy) the stored weights are
     * uploaded again. A version the worker cannot run at all (trained on other features) gives way to
     * the version the worker can run: the result says which one was used.
     */
    private async analyzeWithRestore(
        job: AnalysisJob,
        payload: Buffer,
        fp: FingerprintResult,
        modelVersion: string
    ): Promise<{ result: WorkerAnalysisResult; modelVersion: string }> {
        const call = (version: string) =>
            this.worker.analyze(payload, job.filename, {
                modelVersion: version,
                fingerprint: fp.fingerprint,
                recognition: fp.recognition,
                hint: job.hintTitle ? { artist: job.hintArtist ?? "", title: job.hintTitle } : null,
            });
        try {
            return { result: await call(modelVersion), modelVersion };
        } catch (error) {
            const missing =
                error instanceof WorkerError &&
                error.status === 409 &&
                error.detail?.startsWith("genre_model_missing");
            if (!missing) throw error;
            if (await this.modelsService.restoreOnWorker(modelVersion)) {
                return { result: await call(modelVersion), modelVersion };
            }
            const current = await this.modelsService.resyncWithWorker();
            if (current === modelVersion) throw error;
            this.logger.warn(
                `Job ${job.id}: model ${modelVersion} cannot run on the worker, using ${current}`
            );
            return { result: await call(current), modelVersion: current };
        }
    }

    private async storeResult(
        fingerprint: string,
        modelVersion: string,
        result: WorkerAnalysisResult
    ): Promise<TrackAnalysis> {
        const { embedding, features, ...rest } = result;
        const entity = this.analyses.create({
            fingerprint,
            modelVersion,
            result: rest,
            embedding,
            features,
            genre: result.genre,
            processingMs: result.processing_ms,
        });
        await this.analyses.upsert(entity, {
            conflictPaths: ["fingerprint", "modelVersion"],
        });
        return this.analyses.findOneOrFail({ where: { fingerprint, modelVersion } });
    }

    /** Second stage. A failure only leaves the themes out: the next analysis of the recording retries. */
    private async addThemes(analysis: TrackAnalysis, lyrics: string): Promise<void> {
        try {
            const themes = await this.worker.themes(lyrics);
            await this.analyses.update(analysis.id, {
                result: withThemes(analysis.result, themes),
            });
        } catch (error) {
            this.logger.warn(`No themes for analysis ${analysis.id}: ${String(error)}`);
        }
    }

    private async fail(job: AnalysisJob, message: string, durationMs?: number): Promise<void> {
        try {
            await this.jobs.update(job.id, {
                status: JobStatus.Failed,
                error: message.slice(0, MAX_ERROR_LENGTH),
                durationMs: durationMs ?? null,
                finishedAt: new Date(),
            });
            this.events.publish(job.userId, job.id);
        } catch (error) {
            this.logger.error(`Could not mark job ${job.id} as failed: ${String(error)}`);
        }
    }

    /** Sends one push when all of the user's queued tracks are finished. */
    private async notifyIfQueueEmpty(userId: string): Promise<void> {
        try {
            // Atomically claim finished, unnotified jobs only if no active job remains for this user,
            // so two jobs finishing concurrently never send duplicate push notifications.
            const rows: unknown = await this.dataSource.query(
                `UPDATE analysis_jobs
                 SET notified = true
                 WHERE user_id = $1
                   AND notified = false
                   AND status IN ('done', 'failed')
                   AND NOT EXISTS (
                       SELECT 1 FROM analysis_jobs
                       WHERE user_id = $1 AND status = ANY($2::text[])
                   )
                 RETURNING status`,
                [userId, ACTIVE_STATUSES]
            );
            const finished = returnedRows(rows, z.object({ status: z.enum(JobStatus) }));
            if (finished.length === 0) return;

            const user = await this.usersService.findById(userId);
            if (!user?.pushToken) return;
            const done = finished.filter((j) => j.status === JobStatus.Done).length;
            const failed = finished.length - done;
            await this.push.send(
                user.pushToken,
                "Sortund",
                failed > 0
                    ? `Analysis finished: ${done} ready, ${failed} failed`
                    : `Analysis finished: ${done} track(s) ready`,
                { type: "analysis_finished", done, failed },
                () => this.usersService.setPushToken(userId, null)
            );
        } catch (error) {
            this.logger.warn(`Notification step failed: ${String(error)}`);
        }
    }
}
