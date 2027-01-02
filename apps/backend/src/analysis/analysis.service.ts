import {
    BadRequestException,
    ForbiddenException,
    GoneException,
    Injectable,
    NotFoundException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import {
    Observable,
    concatMap,
    from,
    ignoreElements,
    endWith,
    map,
    merge,
    mergeAll,
    takeUntil,
    timer,
} from "rxjs";
import { DataSource, In, MoreThanOrEqual, Repository } from "typeorm";
import { ACTIVE_STATUSES, AnalysisJob, JobStatus } from "./entities/analysis-job.entity";
import { TrackAnalysis } from "./entities/track-analysis.entity";
import { JobEvents } from "./job-events";
import { UsersService } from "../users/users.service";
import { ModelsService } from "../models/models.service";
import { isRecord } from "../common/types/narrowing";
import { returnedRows } from "../common/types/sql";
import { z } from "zod";

export const SUPPORTED_EXTENSIONS = [".mp3", ".m4a", ".wav", ".ogg", ".flac"];
export const MAX_FRAGMENT_BYTES = 12 * 1024 * 1024;

/** Proxies and phones drop a connection that stays silent; the app reconnects after 60 s of silence. */
const PING_INTERVAL_MS = 25_000;
/** A stream is authorised only when it opens: a blocked user or ended session loses it by then. */
const MAX_STREAM_MS = 10 * 60_000;

export interface Usage {
    used: number;
    pending: number;
    limit: number;
    remaining: number;
    periodStart: string;
    periodEnd: string;
}

export interface JobDto {
    id: string;
    trackId: string;
    status: JobStatus;
    error: string | null;
    fromCache: boolean;
    fingerprint: string | null;
    modelVersion: string | null;
    createdAt: Date;
    finishedAt: Date | null;
    result?: Record<string, unknown> | null;
}

export type JobStreamEvent = { type: "job"; data: JobDto } | { type: "ping"; data: "" };

export function monthBounds(now = new Date()): { start: Date; end: Date } {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    return { start, end };
}

/**
 * Minimum cosine similarity of audio embeddings to count as "similar". Calibrated on GTZAN: unrelated
 * tracks score around 0 (different genres: mean -0.01), at 0.30 96 % of cross-genre pairs are dropped
 * while a track's nearest neighbours (typically 0.5-0.9) are kept.
 */
export const MIN_SIMILARITY = 0.3;

/** Candidates ranked by similarity to `target`; tracks below MIN_SIMILARITY are not returned. */
export function rankSimilar(
    target: number[],
    embeddings: Map<string, number[]>,
    candidates: string[],
    limit: number,
    minScore = MIN_SIMILARITY
): { fingerprint: string; score: number }[] {
    return candidates
        .flatMap((fp) => {
            const embedding = embeddings.get(fp);
            if (!embedding) return [];
            const score = Math.round(cosineSimilarity(target, embedding) * 1000) / 1000;
            return [{ fingerprint: fp, score }];
        })
        .filter((r) => r.score >= minScore)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
}

export function cosineSimilarity(a: number[], b: number[]): number {
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (const [i, x] of a.entries()) {
        const y = b[i];
        if (y === undefined) break; // the shorter vector sets the length
        dot += x * y;
        na += x * x;
        nb += y * y;
    }
    return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

@Injectable()
export class AnalysisService {
    constructor(
        @InjectRepository(AnalysisJob)
        private readonly jobs: Repository<AnalysisJob>,
        @InjectRepository(TrackAnalysis)
        private readonly analyses: Repository<TrackAnalysis>,
        private readonly usersService: UsersService,
        private readonly modelsService: ModelsService,
        private readonly events: JobEvents,
        private readonly dataSource: DataSource
    ) {}

    async usage(userId: string): Promise<Usage> {
        const { start, end } = monthBounds();
        const { used, pending, limit } = await this.limitState(userId, this.jobs);
        return {
            used,
            pending,
            limit,
            remaining: Math.max(0, limit - used),
            periodStart: start.toISOString(),
            periodEnd: end.toISOString(),
        };
    }

    /** The user's monthly limit, the analyses finished this month and the jobs still waiting. */
    private async limitState(userId: string, repo: Repository<AnalysisJob>) {
        const user = await this.usersService.findById(userId);
        if (!user) throw new NotFoundException();
        const { start } = monthBounds();
        const [used, pending] = await Promise.all([
            repo.count({
                where: { userId, countsTowardLimit: true, finishedAt: MoreThanOrEqual(start) },
            }),
            repo.count({ where: { userId, status: In(ACTIVE_STATUSES) } }),
        ]);
        return { used, pending, limit: user.monthlyAnalysisLimit };
    }

    async enqueue(
        userId: string,
        params: {
            trackId: string;
            filename: string;
            payload: Buffer;
            force: boolean;
            hintArtist?: string;
            hintTitle?: string;
        }
    ): Promise<JobDto> {
        const lower = params.filename.toLowerCase();
        if (!SUPPORTED_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
            throw new BadRequestException("Unsupported audio format");
        }
        if (params.payload.length === 0 || params.payload.length > MAX_FRAGMENT_BYTES) {
            throw new BadRequestException("Audio fragment is empty or too large");
        }

        return this.dataSource.transaction(async (manager) => {
            // Serialise enqueues of the same user so two parallel uploads cannot overrun the limit.
            await manager.query("SELECT pg_advisory_xact_lock(hashtext($1))", [userId]);

            // A track that is already waiting is not queued twice.
            const duplicate = await manager.findOne(AnalysisJob, {
                where: {
                    userId,
                    clientTrackId: params.trackId,
                    status: In(ACTIVE_STATUSES),
                },
            });
            if (duplicate) return this.toDto(duplicate);

            await this.assertWithinLimit(userId, manager.getRepository(AnalysisJob));

            const job = await manager.save(
                manager.create(AnalysisJob, {
                    userId,
                    clientTrackId: params.trackId,
                    filename: params.filename.slice(0, 512),
                    payload: params.payload,
                    force: params.force,
                    hintArtist: params.hintArtist?.slice(0, 300) || null,
                    hintTitle: params.hintTitle?.slice(0, 300) || null,
                    status: JobStatus.Queued,
                })
            );
            return this.toDto(job);
        });
    }

    private async assertWithinLimit(userId: string, repo: Repository<AnalysisJob>): Promise<void> {
        const { used, pending, limit } = await this.limitState(userId, repo);
        if (used + pending >= limit) {
            throw new ForbiddenException({
                code: "LIMIT_EXCEEDED",
                message: "Monthly analysis limit reached",
                used,
                pending,
                limit,
            });
        }
    }

    async retry(jobId: string, userId?: string): Promise<JobDto> {
        const job = await this.jobs
            .createQueryBuilder("j")
            .addSelect("j.payload IS NOT NULL", "has_payload")
            .where("j.id = :jobId", { jobId })
            .getRawAndEntities();
        const entity = job.entities[0];
        const raw: unknown = job.raw[0];
        if (!entity || (userId && entity.userId !== userId)) {
            throw new NotFoundException("Job not found");
        }
        if (entity.status !== JobStatus.Failed) {
            throw new BadRequestException("Only failed jobs can be retried");
        }
        if (!isRecord(raw) || raw.has_payload !== true) {
            throw new GoneException("The audio fragment is no longer stored; upload it again");
        }
        if (userId) await this.assertWithinLimit(entity.userId, this.jobs);

        // A retry starts with fresh attempts, or a job that timed out before would fail on its first stall.
        await this.jobs.update(entity.id, {
            status: JobStatus.Queued,
            error: null,
            attempts: 0,
            startedAt: null,
            finishedAt: null,
            notified: false,
        });
        entity.status = JobStatus.Queued;
        entity.error = null;
        entity.finishedAt = null;
        return this.toDto(entity);
    }

    async getJobs(userId: string, ids: string[]): Promise<JobDto[]> {
        if (ids.length === 0) return [];
        const jobs = await this.jobs.find({ where: { userId, id: In(ids) } });
        return this.withResults(jobs);
    }

    /** The user's jobs with their results, each time one changes. Starts with a ping: "subscribed". */
    jobEvents(userId: string): Observable<JobStreamEvent> {
        const changed = this.events.changedJobs(userId);
        const jobs = changed.pipe(
            concatMap((jobId) => from(this.getJobs(userId, [jobId])).pipe(mergeAll())),
            map((data): JobStreamEvent => ({ type: "job", data }))
        );
        const pings = timer(0, PING_INTERVAL_MS).pipe(
            map((): JobStreamEvent => ({ type: "ping", data: "" }))
        );
        const shutdown = changed.pipe(ignoreElements(), endWith(true));
        return merge(jobs, pings).pipe(takeUntil(merge(timer(MAX_STREAM_MS), shutdown)));
    }

    async recentJobs(userId: string, limit = 50): Promise<JobDto[]> {
        const jobs = await this.jobs.find({
            where: { userId },
            order: { createdAt: "DESC" },
            take: limit,
        });
        return jobs.map((j) => this.toDto(j));
    }

    private async withResults(jobs: AnalysisJob[]): Promise<JobDto[]> {
        const analysisIds = jobs.map((j) => j.analysisId).filter((id): id is string => !!id);
        const analyses = analysisIds.length
            ? await this.analyses.find({ where: { id: In(analysisIds) } })
            : [];
        const byId = new Map(analyses.map((a) => [a.id, a]));
        return jobs.map((j) =>
            this.toDto(j, j.analysisId ? (byId.get(j.analysisId)?.result ?? null) : null)
        );
    }

    toDto(job: AnalysisJob, result?: Record<string, unknown> | null): JobDto {
        const dto: JobDto = {
            id: job.id,
            trackId: job.clientTrackId,
            status: job.status,
            error: job.error,
            fromCache: job.fromCache,
            fingerprint: job.fingerprint,
            modelVersion: job.modelVersion,
            createdAt: job.createdAt,
            finishedAt: job.finishedAt,
        };
        if (result !== undefined) dto.result = result;
        return dto;
    }

    async modelInfo() {
        const active = await this.modelsService.getActive();
        return {
            version: active?.version ?? (await this.modelsService.getActiveVersion()),
            activatedAt: active?.activatedAt ?? null,
            accuracy: active?.metrics?.accuracy ?? null,
            labels: active?.metrics?.labels ?? [],
        };
    }

    /** The user's own analysed tracks ranked by similarity to `fingerprint`, one of them. */
    async similar(userId: string, fingerprint: string, candidates: string[], limit: number) {
        // Only tracks this user analysed: the shared cache must not tell who analysed what.
        const owned = await this.ownedFingerprints(userId, [fingerprint, ...candidates]);
        if (!owned.has(fingerprint))
            throw new NotFoundException("The track has not been analysed yet");
        const unique = [...new Set(candidates.filter((c) => c !== fingerprint && owned.has(c)))];
        if (unique.length === 0) return [];
        const rows = await this.analyses
            .createQueryBuilder("a")
            .select(["a.fingerprint", "a.createdAt"])
            .addSelect("a.embedding")
            .where("a.fingerprint IN (:...fps)", { fps: [fingerprint, ...unique] })
            .andWhere("a.embedding IS NOT NULL")
            .orderBy("a.createdAt", "DESC")
            .getMany();

        const embeddings = new Map<string, number[]>();
        for (const row of rows) {
            if (row.embedding && !embeddings.has(row.fingerprint)) {
                embeddings.set(row.fingerprint, row.embedding);
            }
        }
        const target = embeddings.get(fingerprint);
        if (!target) throw new NotFoundException("The track has not been analysed yet");

        return rankSimilar(target, embeddings, unique, limit);
    }

    private async ownedFingerprints(userId: string, fingerprints: string[]): Promise<Set<string>> {
        const rows: unknown = await this.jobs
            .createQueryBuilder("j")
            .select("DISTINCT j.fingerprint", "fingerprint")
            .where("j.user_id = :userId", { userId })
            .andWhere("j.fingerprint IN (:...fingerprints)", { fingerprints })
            .getRawMany();
        return new Set(
            returnedRows(rows, z.object({ fingerprint: z.string() })).map((r) => r.fingerprint)
        );
    }
}
