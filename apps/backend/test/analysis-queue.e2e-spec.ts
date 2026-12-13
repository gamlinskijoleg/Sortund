import { BadRequestException, ForbiddenException, GoneException } from "@nestjs/common";
import { DataSource } from "typeorm";
import { WorkerError } from "../src/ai-worker/ai-worker.client";
import {
    AnalysisProcessor,
    FAILED_PAYLOADS_KEPT_PER_USER,
} from "../src/analysis/analysis.processor";
import { AnalysisService } from "../src/analysis/analysis.service";
import { AnalysisJob, JobStatus } from "../src/analysis/entities/analysis-job.entity";
import { ModelsService } from "../src/models/models.service";
import { analysisResult, startBackend, type Backend } from "./support/backend";

/** The analysis queue end to end against PostgreSQL: limits, cache, failures and retries. */
describe("analysis queue (PostgreSQL)", () => {
    let backend: Backend;
    let service: AnalysisService;
    let processor: AnalysisProcessor;
    let dataSource: DataSource;

    beforeAll(async () => {
        backend = await startBackend();
        service = backend.app.get(AnalysisService);
        processor = backend.app.get(AnalysisProcessor);
        dataSource = backend.app.get(DataSource);
    });
    afterAll(() => backend.close());

    let nextFingerprint = 0;
    beforeEach(() => {
        // A new recording per test, so the shared cache of analyses does not leak between tests.
        const fingerprint = `test:${Date.now()}:${nextFingerprint++}`;
        backend.worker.fingerprint.mockResolvedValue({ fingerprint, recognition: null });
        backend.worker.analyze.mockResolvedValue(analysisResult(fingerprint));
    });

    const fragment = Buffer.from("fragment of audio");
    const enqueue = (userId: string, trackId: string, options: { force?: boolean } = {}) =>
        service.enqueue(userId, {
            trackId,
            filename: "song.mp3",
            payload: fragment,
            force: options.force ?? false,
        });
    const stored = (id: string) =>
        dataSource
            .getRepository(AnalysisJob)
            .createQueryBuilder("j")
            .addSelect("j.payload")
            .where("j.id = :id", { id })
            .getOneOrFail();

    describe("enqueue", () => {
        it("queues a track once while it waits", async () => {
            const user = await backend.newUser();
            const first = await enqueue(user.id, "track-1");
            const again = await enqueue(user.id, "track-1");

            expect(first.status).toBe(JobStatus.Queued);
            expect(again.id).toBe(first.id);
        });

        it("refuses files it cannot analyse", async () => {
            const user = await backend.newUser();
            const upload = (filename: string, payload: Buffer) =>
                service.enqueue(user.id, { trackId: "t", filename, payload, force: false });

            await expect(upload("notes.txt", fragment)).rejects.toThrow(BadRequestException);
            await expect(upload("song.mp3", Buffer.alloc(0))).rejects.toThrow(BadRequestException);
        });

        it("counts waiting jobs toward the monthly limit", async () => {
            const user = await backend.newUser(2);
            await enqueue(user.id, "a");
            await enqueue(user.id, "b");

            const refused = enqueue(user.id, "c");
            await expect(refused).rejects.toThrow(ForbiddenException);
            await expect(refused).rejects.toMatchObject({
                response: { code: "LIMIT_EXCEEDED", used: 0, pending: 2, limit: 2 },
            });
        });

        it("does not let parallel uploads overrun the limit", async () => {
            const user = await backend.newUser(2);

            const results = await Promise.allSettled(
                ["a", "b", "c", "d"].map((track) => enqueue(user.id, track))
            );

            expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
        });
    });

    describe("processing", () => {
        it("analyses a fragment, frees its audio and counts it", async () => {
            const user = await backend.newUser();
            const job = await enqueue(user.id, "track");

            await processor.process(job.id);

            const done = await stored(job.id);
            expect(done).toMatchObject({
                status: JobStatus.Done,
                fromCache: false,
                countsTowardLimit: true,
                payload: null,
            });
            const usage = await service.usage(user.id);
            expect(usage).toMatchObject({ used: 1, pending: 0, remaining: 99 });
            const [withResult] = await service.getJobs(user.id, [job.id]);
            expect(withResult?.result).toMatchObject({ genre: "rock", title: "Song" });
            expect(withResult?.result).not.toHaveProperty("embedding");
        });

        it("serves a known recording from the cache without counting it", async () => {
            const [first, second] = [await backend.newUser(), await backend.newUser()];
            await processor.process((await enqueue(first.id, "t")).id);
            const cachedJob = await enqueue(second.id, "t");

            await processor.process(cachedJob.id);

            expect(await stored(cachedJob.id)).toMatchObject({
                status: JobStatus.Done,
                fromCache: true,
                countsTowardLimit: false,
            });
            expect(backend.worker.analyze).toHaveBeenCalledTimes(1);
        });

        it("analyses a cached recording again when forced", async () => {
            const user = await backend.newUser();
            await processor.process((await enqueue(user.id, "t")).id);
            const forced = await enqueue(user.id, "t", { force: true });

            await processor.process(forced.id);

            expect(await stored(forced.id)).toMatchObject({ fromCache: false });
            expect(backend.worker.analyze).toHaveBeenCalledTimes(2);
        });

        it("uploads a model the worker lost and tries once more", async () => {
            const models = backend.app.get(ModelsService);
            const restore = vi.spyOn(models, "restoreOnWorker").mockResolvedValue(true);
            backend.worker.analyze.mockRejectedValueOnce(
                new WorkerError("missing", 409, "genre_model_missing:v1")
            );
            const user = await backend.newUser();
            const job = await enqueue(user.id, "t");

            await processor.process(job.id);

            expect(restore).toHaveBeenCalledWith(await models.getActiveVersion());
            expect(backend.worker.analyze).toHaveBeenCalledTimes(2);
            expect((await stored(job.id)).status).toBe(JobStatus.Done);
        });

        it("claims at most ANALYSIS_CONCURRENCY jobs per tick, oldest first", async () => {
            // The queue is shared by every user: jobs left waiting by other tests would be older.
            await dataSource.query(
                "UPDATE analysis_jobs SET status = 'failed' WHERE status = 'queued'"
            );
            const user = await backend.newUser();
            const jobs = [await enqueue(user.id, "1"), await enqueue(user.id, "2")];
            const waiting = await enqueue(user.id, "3");
            let release: () => void = () => undefined;
            backend.worker.fingerprint.mockReturnValue(
                new Promise((resolve) => {
                    release = () => resolve({ fingerprint: "slow", recognition: null });
                })
            );

            await processor.tick();

            const statuses = await Promise.all([...jobs, waiting].map((j) => stored(j.id)));
            expect(statuses.map((j) => j.status)).toEqual([
                JobStatus.Processing,
                JobStatus.Processing,
                JobStatus.Queued,
            ]);
            release();
            await vi.waitFor(async () => {
                const finished = await Promise.all(jobs.map((j) => stored(j.id)));
                expect(finished.every((j) => j.status === JobStatus.Done)).toBe(true);
            });
        });
    });

    describe("failures and retries", () => {
        it("keeps the fragment of a failed job, which does not count, for a retry", async () => {
            backend.worker.analyze.mockRejectedValue(new WorkerError("boom", 500));
            const user = await backend.newUser(1);
            const job = await enqueue(user.id, "t");

            await processor.process(job.id);

            const failed = await stored(job.id);
            expect(failed).toMatchObject({ status: JobStatus.Failed, error: "boom" });
            expect(failed.payload).not.toBeNull();
            expect(await service.usage(user.id)).toMatchObject({ used: 0, remaining: 1 });

            const retried = await service.retry(job.id, user.id);
            expect(retried.status).toBe(JobStatus.Queued);
            await expect(service.retry(job.id, user.id)).rejects.toThrow(BadRequestException);
        });

        it(`keeps the audio of only the newest ${FAILED_PAYLOADS_KEPT_PER_USER} failed jobs`, async () => {
            backend.worker.analyze.mockRejectedValue(new WorkerError("boom", 500));
            const user = await backend.newUser();
            const ids: string[] = [];
            for (let i = 0; i <= FAILED_PAYLOADS_KEPT_PER_USER; i++) {
                const job = await enqueue(user.id, `t${i}`);
                await processor.process(job.id);
                ids.push(job.id);
            }

            const withAudio = await Promise.all(
                ids.map(async (id) => !!(await stored(id)).payload)
            );
            expect(withAudio).toEqual([
                false,
                ...Array<boolean>(FAILED_PAYLOADS_KEPT_PER_USER).fill(true),
            ]);
            await expect(service.retry(ids[0]!, user.id)).rejects.toThrow(GoneException);
        });

        it("does not show or retry another user's jobs", async () => {
            const [owner, stranger] = [await backend.newUser(), await backend.newUser()];
            const job = await enqueue(owner.id, "t");

            expect(await service.getJobs(stranger.id, [job.id])).toEqual([]);
            await expect(service.retry(job.id, stranger.id)).rejects.toThrow("Job not found");
        });
    });
});
