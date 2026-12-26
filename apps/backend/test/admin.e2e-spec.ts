import { randomUUID } from "crypto";
import request from "supertest";
import { DataSource } from "typeorm";
import { AnalysisJob, JobStatus } from "../src/analysis/entities/analysis-job.entity";
import { TrackAnalysis } from "../src/analysis/entities/track-analysis.entity";
import { type User, UserRole } from "../src/users/entities/user.entity";
import { UsersService } from "../src/users/users.service";
import { startBackend, type Backend } from "./support/backend";

/** The admin API over HTTP: who may use it, and what its actions change for the users. */
describe("admin API (PostgreSQL)", () => {
    let backend: Backend;
    let dataSource: DataSource;
    let admin: User;
    let adminToken: string;

    beforeAll(async () => {
        backend = await startBackend();
        dataSource = backend.app.get(DataSource);
        // Statistics and queue counters cover the whole table; other test files leave jobs in it.
        await dataSource.getRepository(AnalysisJob).createQueryBuilder().delete().execute();
        ({ user: admin, token: adminToken } = await newAdmin());
    });
    afterAll(() => backend.close());

    async function newAdmin() {
        const user = await backend.newUser();
        await backend.app.get(UsersService).update(user.id, { role: UserRole.Admin });
        return { user, token: await tokenOf(user) };
    }
    const tokenOf = async (user: User) => (await backend.signIn(user)).accessToken;
    const as = (token: string) => ({ Authorization: `Bearer ${token}` });
    const get = (path: string, token = adminToken) =>
        request(backend.adminApi).get(path).set(as(token));
    const patchUser = (id: string, changes: object, token = adminToken) =>
        request(backend.adminApi).patch(`/admin/users/${id}`).set(as(token)).send(changes);
    const upload = (token: string) =>
        request(backend.publicApi)
            .post("/analysis/jobs")
            .set(as(token))
            .field("trackId", randomUUID())
            .attach("file", Buffer.from("audio"), "song.mp3");
    const saveJob = (user: User, job: Partial<AnalysisJob>) =>
        dataSource.getRepository(AnalysisJob).save({
            userId: user.id,
            clientTrackId: randomUUID(),
            filename: "song.mp3",
            ...job,
        });

    describe("access", () => {
        it.each([
            ["get", "/admin/users"],
            ["patch", `/admin/users/${randomUUID()}`],
            ["get", "/admin/queue"],
            ["get", "/admin/jobs"],
            ["post", `/admin/jobs/${randomUUID()}/retry`],
            ["post", "/admin/jobs/retry-failed"],
            ["get", "/admin/stats"],
            ["get", "/admin/corrections"],
            ["patch", `/admin/corrections/${randomUUID()}`],
            ["get", "/admin/models"],
            ["post", "/admin/models/train"],
            ["post", `/admin/models/${randomUUID()}/activate`],
        ] as const)("refuses an ordinary user: %s %s", async (method, path) => {
            const token = await tokenOf(await backend.newUser());

            await request(backend.adminApi)[method](path).set(as(token)).expect(403);
        });

        it("takes the rights away from a token issued before the demotion", async () => {
            const former = await newAdmin();
            await get("/admin/queue", former.token).expect(200);

            await patchUser(former.user.id, { role: "user" }).expect(200);

            await get("/admin/queue", former.token).expect(403);
        });
    });

    describe("users", () => {
        it.each([{ isBlocked: true }, { role: "user" }])(
            "does not let an admin lock themselves out with %j",
            async (changes) => {
                await patchUser(admin.id, changes).expect(400);

                await get("/admin/queue").expect(200);
            }
        );

        it("signs a blocked user out at once; unblocking does not revive the old session", async () => {
            const user = await backend.newUser();
            const token = await tokenOf(user);
            const me = (t: string) => request(backend.publicApi).get("/users/me").set(as(t));
            await me(token).expect(200);

            await patchUser(user.id, { isBlocked: true }).expect(200);
            await me(token).expect(401);

            await patchUser(user.id, { isBlocked: false }).expect(200);
            await me(token).expect(401);
            await me(await tokenOf(user)).expect(200);
        });

        it("applies a changed analysis limit to the next upload", async () => {
            const user = await backend.newUser(0);
            const token = await tokenOf(user);
            const refused = await upload(token).expect(403);
            expect(refused.body).toMatchObject({ code: "LIMIT_EXCEEDED", limit: 0 });

            await patchUser(user.id, { monthlyAnalysisLimit: 1 }).expect(200);

            await upload(token).expect(201);
        });

        it.each([
            { monthlyAnalysisLimit: -1 },
            { role: "owner" },
            { email: "someone@example.com" },
            { passwordHash: "x" },
        ])("rejects %j and changes nothing", async (changes) => {
            const user = await backend.newUser();

            await patchUser(user.id, changes).expect(400);

            expect(await backend.app.get(UsersService).findById(user.id)).toEqual(user);
        });

        it("finds a user by e-mail with this month's use, without the password hash", async () => {
            const user = await backend.newUser(5);
            const finishedAt = new Date();
            const lastMonth = new Date(finishedAt.getTime() - 32 * 86_400_000);
            const done = { status: JobStatus.Done, countsTowardLimit: true, finishedAt };
            await saveJob(user, done);
            await saveJob(user, { ...done, countsTowardLimit: false }); // served from the cache
            await saveJob(user, { ...done, finishedAt: lastMonth });

            const res = await get(`/admin/users?search=${user.email.toUpperCase()}`).expect(200);

            expect(res.body).toMatchObject({
                total: 1,
                items: [{ id: user.id, usedThisMonth: 1 }],
            });
            expect(JSON.stringify(res.body)).not.toContain(user.passwordHash);
        });
    });

    describe("queue", () => {
        it("requeues failed jobs with fresh attempts, except those whose audio is gone", async () => {
            const user = await backend.newUser();
            const failed = { status: JobStatus.Failed, error: "worker down", attempts: 3 };
            const kept = await saveJob(user, { ...failed, payload: Buffer.from("audio") });
            const gone = await saveJob(user, { ...failed, payload: null });

            const res = await request(backend.adminApi)
                .post("/admin/jobs/retry-failed")
                .set(as(adminToken))
                .expect(200);

            expect(res.body).toEqual({ requeued: 1 });
            const repo = dataSource.getRepository(AnalysisJob);
            expect(await repo.findOneByOrFail({ id: kept.id })).toMatchObject({
                status: JobStatus.Queued,
                attempts: 0,
                error: null,
            });
            expect(await repo.findOneByOrFail({ id: gone.id })).toMatchObject(failed);
        });

        it("lists failed jobs with their owner and never the audio", async () => {
            const user = await backend.newUser();
            const job = await saveJob(user, {
                status: JobStatus.Failed,
                error: "unsupported",
                payload: Buffer.from("secret audio"),
            });

            const res = await get("/admin/jobs?status=failed&pageSize=1").expect(200);

            expect(res.body).toMatchObject({
                items: [{ id: job.id, email: user.email, error: "unsupported" }],
            });
            expect(JSON.stringify(res.body)).not.toContain("payload");
        });
    });

    it("reports the cache ratio, both average times and a row for every day", async () => {
        await dataSource.getRepository(AnalysisJob).createQueryBuilder().delete().execute();
        const user = await backend.newUser();
        const analysis = await dataSource.getRepository(TrackAnalysis).save({
            fingerprint: randomUUID(),
            modelVersion: "v1",
            result: {},
            genre: "rock",
        });
        const done = {
            status: JobStatus.Done,
            finishedAt: new Date(),
            analysisId: analysis.id,
        };
        await saveJob(user, { ...done, fromCache: false, durationMs: 9000 });
        await saveJob(user, { ...done, fromCache: false, durationMs: 11_000 });
        await saveJob(user, { ...done, fromCache: true, durationMs: 100 });
        await saveJob(user, { status: JobStatus.Failed, finishedAt: new Date() });

        const res = await get("/admin/stats?days=2").expect(200);

        expect(res.body).toMatchObject({
            analysesTotal: 3,
            cacheHitRatio: 0.333,
            avgAnalysisMs: 10_000,
            avgCacheMs: 100,
            topGenres: [{ genre: "rock", count: 3 }],
            queue: { queued: 0, processing: 0, done: 3, failed: 1 },
            days: [
                { analyses: 0, activeUsers: 0 },
                { analyses: 0, activeUsers: 0 },
                { analyses: 3, fromCache: 1, activeUsers: 1 },
            ],
        });
    });
});
