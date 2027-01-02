import { BadRequestException, ForbiddenException, GoneException } from "@nestjs/common";
import request from "supertest";
import { DataSource } from "typeorm";
import { WorkerError } from "../src/ai-worker/ai-worker.client";
import {
    AnalysisProcessor,
    FAILED_PAYLOADS_KEPT_PER_USER,
    MAX_JOB_ATTEMPTS,
} from "../src/analysis/analysis.processor";
import { AnalysisService } from "../src/analysis/analysis.service";
import { AnalysisJob, JobStatus } from "../src/analysis/entities/analysis-job.entity";
import { NameLookup } from "../src/analysis/entities/name-lookup.entity";
import { NameLookupService, lookupKey } from "../src/analysis/name-lookup.service";
import { PushService } from "../src/analysis/push.service";
import { isRecord } from "../src/common/types/narrowing";
import { ModelsService } from "../src/models/models.service";
import { UsersService } from "../src/users/users.service";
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

        it("analyses with the worker's version when the active one cannot run there", async () => {
            const models = backend.app.get(ModelsService);
            const active = await models.getActiveVersion();
            vi.spyOn(models, "restoreOnWorker").mockResolvedValue(false);
            const resync = vi.spyOn(models, "resyncWithWorker").mockResolvedValue("v-runnable");
            backend.worker.analyze.mockRejectedValueOnce(
                new WorkerError("missing", 409, `genre_model_missing:${active}`)
            );
            const user = await backend.newUser();
            const job = await enqueue(user.id, "t");

            await processor.process(job.id);

            expect(resync).toHaveBeenCalled();
            expect(backend.worker.analyze.mock.calls.at(-1)?.[2]).toMatchObject({
                modelVersion: "v-runnable",
            });
            expect(await stored(job.id)).toMatchObject({
                status: JobStatus.Done,
                modelVersion: "v-runnable",
            });
            vi.restoreAllMocks();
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

    describe("themes, the second stage", () => {
        const themes = [{ label: "love", confidence: 0.9 }];
        /** What the worker answers for a song with lyrics, or what a cached row holds after stage one. */
        const unread = (fingerprint: string) => ({
            ...analysisResult(fingerprint),
            lyrics: "All you need is love",
            themes: null,
            tags: [{ label: "rock", category: "genre", confidence: 0.8 }],
        });
        beforeEach(() => {
            backend.worker.themes.mockReset().mockResolvedValue(themes);
            backend.worker.analyze.mockImplementation(
                (_payload: Buffer, _name: string, options: { fingerprint: string }) =>
                    Promise.resolve(unread(options.fingerprint))
            );
        });

        it("offers the result while the themes are worked out, then adds them", async () => {
            const user = await backend.newUser();
            const job = await enqueue(user.id, "t");
            let meanwhile: unknown;
            backend.worker.themes.mockImplementation(async () => {
                [meanwhile] = await service.getJobs(user.id, [job.id]);
                return themes;
            });

            await processor.process(job.id);

            expect(meanwhile).toMatchObject({
                finishedAt: null,
                result: { title: "Song", themes: null },
            });
            expect(backend.worker.themes).toHaveBeenCalledWith("All you need is love");
            const [done] = await service.getJobs(user.id, [job.id]);
            expect(done).toMatchObject({ status: JobStatus.Done, result: { themes } });
            expect(done?.result?.tags).toEqual([
                { label: "rock", category: "genre", confidence: 0.8 },
                { label: "love", category: "theme", confidence: 0.9 },
            ]);
            expect(await service.usage(user.id)).toMatchObject({ used: 1, pending: 0 });
        });

        it("finishes without themes when they fail, and the next analysis adds them", async () => {
            backend.worker.themes.mockRejectedValueOnce(new WorkerError("out of memory", 500));
            const user = await backend.newUser();
            const first = await enqueue(user.id, "t");
            await processor.process(first.id);
            expect(await service.getJobs(user.id, [first.id])).toMatchObject([
                { status: JobStatus.Done, error: null, result: { title: "Song", themes: null } },
            ]);

            const second = await enqueue(user.id, "t");
            await processor.process(second.id);

            expect(await service.getJobs(user.id, [second.id])).toMatchObject([
                { status: JobStatus.Done, fromCache: true, result: { themes } },
            ]);
            expect(backend.worker.analyze).toHaveBeenCalledTimes(1);
        });

        it("still counts a job that a restart interrupted between the stages", async () => {
            const user = await backend.newUser();
            const job = await enqueue(user.id, "t");
            await processor.process(job.id);
            // As the crash left it: the first stage is stored, the audio is not freed yet.
            await dataSource.getRepository(AnalysisJob).update(job.id, {
                status: JobStatus.Queued,
                finishedAt: null,
                payload: fragment,
            });

            await processor.process(job.id);

            expect(backend.worker.analyze).toHaveBeenCalledTimes(1);
            expect(await service.usage(user.id)).toMatchObject({ used: 1, pending: 0 });
        });
    });

    describe("event stream", () => {
        /** Opens GET /analysis/events; `next()` is the next event that is not a ping. */
        async function openStream(accessToken: string) {
            const abort = new AbortController();
            const response = await fetch(`${backend.publicApi}/analysis/events`, {
                headers: { Authorization: `Bearer ${accessToken}` },
                signal: abort.signal,
            });
            const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
            let text = "";
            const next = async (): Promise<unknown> => {
                for (;;) {
                    const end = text.indexOf("\n\n");
                    if (end < 0) {
                        const { done, value } = await reader.read();
                        if (done) return null;
                        text += value;
                        continue;
                    }
                    const block = text.slice(0, end);
                    text = text.slice(end + 2);
                    const data = /^data: (.+)$/m.exec(block)?.[1];
                    if (/^event: job$/m.test(block) && data) return JSON.parse(data);
                }
            };
            return { response, next, close: () => abort.abort() };
        }

        it("tells the owner about every stage of a job, and nobody else", async () => {
            const themes = [{ label: "love", confidence: 0.9 }];
            backend.worker.themes.mockResolvedValue(themes);
            backend.worker.analyze.mockResolvedValue({
                ...analysisResult("unused"),
                lyrics: "All you need is love",
                themes: null,
            });
            const [owner, stranger] = [await backend.newUser(), await backend.newUser()];
            const stream = await openStream((await backend.signIn(owner)).accessToken);
            expect(stream.response.headers.get("content-type")).toContain("text/event-stream");

            const foreign = await enqueue(stranger.id, "t");
            await processor.process(foreign.id);
            const job = await enqueue(owner.id, "t");
            await processor.process(job.id);

            // An event carries the job as it is when it is sent, so a quick job may show later stages early.
            const last = async () => {
                for (;;) {
                    const event = await stream.next();
                    expect(event).toMatchObject({ id: job.id, trackId: "t" });
                    if (isRecord(event) && event.status === "done") return event;
                }
            };
            expect(await last()).toMatchObject({
                status: "done",
                result: { title: "Song", themes },
            });
            stream.close();
        });

        it("announces failed jobs", async () => {
            backend.worker.analyze.mockRejectedValue(new WorkerError("boom", 500));
            const user = await backend.newUser();
            const statuses: string[] = [];
            const subscription = service.jobEvents(user.id).subscribe((event) => {
                if (event.type === "job") statuses.push(event.data.status);
            });

            await processor.process((await enqueue(user.id, "t")).id);

            await vi.waitFor(() => expect(statuses.at(-1)).toBe(JobStatus.Failed));
            subscription.unsubscribe();
        });

        it("needs a session", async () => {
            await request(backend.publicApi).get("/analysis/events").expect(401);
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

        it("gives a retried job fresh attempts", async () => {
            backend.worker.analyze.mockRejectedValue(new WorkerError("boom", 500));
            const user = await backend.newUser();
            const job = await enqueue(user.id, "t");
            await processor.process(job.id);
            await dataSource
                .getRepository(AnalysisJob)
                .update(job.id, { attempts: MAX_JOB_ATTEMPTS });

            await service.retry(job.id, user.id);

            expect((await stored(job.id)).attempts).toBe(0);
        });

        it("does not show or retry another user's jobs", async () => {
            const [owner, stranger] = [await backend.newUser(), await backend.newUser()];
            const job = await enqueue(owner.id, "t");

            expect(await service.getJobs(stranger.id, [job.id])).toEqual([]);
            await expect(service.retry(job.id, stranger.id)).rejects.toThrow("Job not found");
        });

        it("requeues stale processing jobs and fails ones that exceeded MAX_JOB_ATTEMPTS", async () => {
            const user = await backend.newUser();
            const repo = dataSource.getRepository(AnalysisJob);
            const staleTime = new Date(Date.now() - 20 * 60_000);
            const retryable = await repo.save(
                repo.create({
                    userId: user.id,
                    clientTrackId: "stale-retryable",
                    filename: "a.mp3",
                    payload: fragment,
                    status: JobStatus.Processing,
                    startedAt: staleTime,
                    attempts: 1,
                })
            );
            const exhausted = await repo.save(
                repo.create({
                    userId: user.id,
                    clientTrackId: "stale-exhausted",
                    filename: "b.mp3",
                    payload: fragment,
                    status: JobStatus.Processing,
                    startedAt: staleTime,
                    attempts: MAX_JOB_ATTEMPTS,
                })
            );

            await processor.requeueStale();

            expect((await stored(retryable.id)).status).toBe(JobStatus.Queued);
            expect((await stored(exhausted.id)).status).toBe(JobStatus.Failed);
        });

        it("does not reject process() when loading the job throws a DB error", async () => {
            const repo = dataSource.getRepository(AnalysisJob);
            const spy = vi.spyOn(repo, "createQueryBuilder").mockImplementationOnce(() => {
                throw new Error("simulated DB blip");
            });
            try {
                await expect(
                    processor.process("00000000-0000-4000-8000-000000000000")
                ).resolves.toBeUndefined();
            } finally {
                spy.mockRestore();
            }
        });

        it("sends at most one push when concurrent jobs finish for the same user", async () => {
            const user = await backend.newUser();
            await backend.app.get(UsersService).setPushToken(user.id, "ExponentPushToken[test]");
            const push = backend.app.get(PushService);
            const sendSpy = vi.spyOn(push, "send").mockResolvedValue(true);
            try {
                const j1 = await enqueue(user.id, "p1");
                const j2 = await enqueue(user.id, "p2");
                await Promise.all([processor.process(j1.id), processor.process(j2.id)]);
                expect(sendSpy).toHaveBeenCalledTimes(1);
            } finally {
                sendSpy.mockRestore();
            }
        });

        it("ranks only tracks the asking user analysed", async () => {
            const analyse = async (userId: string, fingerprint: string) => {
                backend.worker.fingerprint.mockResolvedValueOnce({
                    fingerprint,
                    recognition: null,
                });
                backend.worker.analyze.mockResolvedValueOnce(analysisResult(fingerprint));
                const job = await enqueue(userId, fingerprint);
                await processor.process(job.id);
            };
            const [owner, stranger] = [await backend.newUser(), await backend.newUser()];
            const recording = (name: string) => `test:similar:${Date.now()}:${name}`;
            const [mine, other, theirs] = [
                recording("mine"),
                recording("other"),
                recording("theirs"),
            ];
            await analyse(owner.id, mine);
            await analyse(owner.id, other);
            await analyse(stranger.id, theirs);

            expect(await service.similar(owner.id, mine, [other, theirs], 10)).toEqual([
                { fingerprint: other, score: 1 },
            ]);
            await expect(service.similar(stranger.id, mine, [theirs], 10)).rejects.toThrow(
                "not been analysed"
            );
        });

        it("accepts >100 KB JSON bodies on /analysis/similar and ignores non-UUID ids on /analysis/jobs", async () => {
            const user = await backend.newUser();
            const tokens = await backend.signIn(user);

            const badIds = await request(backend.publicApi)
                .get("/analysis/jobs?ids=------------------------------------")
                .auth(tokens.accessToken, { type: "bearer" })
                .expect(200);
            expect(badIds.body).toEqual([]);

            // >100 KB body (1600 local fingerprints ≈ 112 KB) should not fail with 413
            const candidates = Array.from({ length: 1600 }, (_, i) => `loc:${"a".repeat(60)}${i}`);
            const similar = await request(backend.publicApi)
                .post("/analysis/similar")
                .auth(tokens.accessToken, { type: "bearer" })
                .send({ fingerprint: "loc:missing", candidates });
            expect(similar.status).toBe(404);

            // Empty query string in /analysis/names is rejected with 400 (not 422 from worker)
            await request(backend.publicApi)
                .post("/analysis/names")
                .auth(tokens.accessToken, { type: "bearer" })
                .send({ items: [{ query: "" }] })
                .expect(400);
        });

        it("refreshes created_at on NameLookup upsert so expired empty entries are cached again", async () => {
            const lookups = backend.app.get(NameLookupService);
            const repo = dataSource.getRepository(NameLookup);
            const oldDate = new Date(Date.now() - 40 * 24 * 60 * 60_000);
            const query = `expired-${Date.now()}`;
            const key = lookupKey({ query });
            await repo.save(
                repo.create({
                    lookupKey: key,
                    artist: null,
                    title: null,
                    source: null,
                    createdAt: oldDate,
                })
            );
            backend.worker.lookupNames.mockClear();
            backend.worker.lookupNames.mockResolvedValue({
                results: [{ artist: null, title: null, source: null }],
            });

            await lookups.lookup([{ query }]);
            await lookups.lookup([{ query }]);

            expect(backend.worker.lookupNames).toHaveBeenCalledTimes(1);
        });
    });
});
