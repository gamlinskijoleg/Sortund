import { randomUUID } from "crypto";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { DataSource } from "typeorm";
import { z } from "zod";
import { AppModule } from "../src/app.module";
import { configureAndListen } from "../src/app.setup";
import { MIGRATIONS } from "../src/database/migrations";

const tokens = z.object({ accessToken: z.string().min(1), refreshToken: z.string().min(1) });
const validationError = z.object({
    statusCode: z.literal(400),
    error: z.literal("Bad Request"),
    message: z.array(z.string()),
});

/**
 * The whole backend over real HTTP against a real PostgreSQL (DATABASE_URL): both listeners with the
 * production middleware (`configureAndListen`, the same code as main.ts), migrations on startup.
 */
describe("Sortund backend (e2e)", () => {
    let app: NestExpressApplication;
    let publicApi: string;
    let adminApi: string;
    let closeAdmin: () => Promise<void>;

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication<NestExpressApplication>();
        const running = await configureAndListen(app, { publicPort: 0, adminPort: 0 });
        publicApi = `http://127.0.0.1:${running.publicPort}`;
        adminApi = `http://127.0.0.1:${running.adminPort}`;
        closeAdmin = () =>
            new Promise<void>((resolve, reject) =>
                running.adminServer.close((error) => (error ? reject(error) : resolve()))
            );
    });

    afterAll(async () => {
        await closeAdmin();
        await app.close();
    });

    it("runs every migration on startup", async () => {
        const dataSource = app.get(DataSource);
        expect(await dataSource.showMigrations()).toBe(false); // nothing pending
        const rows: unknown = await dataSource.query('SELECT "name" FROM "migrations"');
        const applied = z
            .array(z.object({ name: z.string() }))
            .parse(rows)
            .map((row) => row.name);
        expect(applied).toEqual(expect.arrayContaining(MIGRATIONS.map((m) => m.name)));
    });

    it("answers the health check on the public port", async () => {
        await request(publicApi).get("/").expect(200).expect("Sortund is listening");
    });

    describe("public port surface", () => {
        it.each(["/admin/", "/admin/users", "/api/docs", "/models", "/%2e%2e/admin"])(
            "hides %s",
            async (path) => {
                const res = await request(publicApi).get(path).expect(404);
                expect(res.body).toEqual({ statusCode: 404, message: "Not Found" });
            }
        );

        it("serves Swagger on the admin port", async () => {
            await request(adminApi).get("/api/docs").redirects(1).expect(200);
        });

        it("still requires an admin token for the admin API on the admin port", async () => {
            await request(adminApi).get("/admin/users").expect(401);
        });
    });

    describe("auth", () => {
        const email = `e2e-${randomUUID()}@example.com`;
        const password = "E2eTestPass1";

        it("registers, logs in and reaches an authenticated route", async () => {
            const registered = await request(publicApi)
                .post("/auth/register")
                .send({ email: `  ${email.toUpperCase()} `, password })
                .expect(201);
            tokens.parse(registered.body);

            const login = await request(publicApi)
                .post("/auth/login")
                .send({ email, password })
                .expect(200);
            const { accessToken } = tokens.parse(login.body);

            const me = await request(publicApi)
                .get("/users/me")
                .auth(accessToken, { type: "bearer" })
                .expect(200);
            expect(me.body).toMatchObject({ email, role: "user" });
            expect(me.body).not.toHaveProperty("passwordHash");
        });

        it("rejects a second registration with the same e-mail", async () => {
            await request(publicApi).post("/auth/register").send({ email, password }).expect(409);
        });

        it("rejects a wrong password", async () => {
            await request(publicApi)
                .post("/auth/login")
                .send({ email, password: "WrongPass1" })
                .expect(401);
        });

        it("rejects non-string login fields with 400 instead of 500", async () => {
            await request(publicApi)
                .post("/auth/login")
                .send({ email, password: 12345 })
                .expect(400);
        });

        it("accepts a User-Agent longer than 500 characters on login", async () => {
            await request(publicApi)
                .post("/auth/login")
                .set("User-Agent", "A".repeat(600))
                .send({ email, password })
                .expect(200);
        });

        it("returns 409 on parallel duplicate registrations instead of 500", async () => {
            const raceEmail = `race-${randomUUID()}@example.com`;
            const [a, b] = await Promise.all([
                request(publicApi).post("/auth/register").send({ email: raceEmail, password }),
                request(publicApi).post("/auth/register").send({ email: raceEmail, password }),
            ]);
            expect([a.status, b.status].sort()).toEqual([201, 409]);
        });

        it("rejects passwords longer than 72 UTF-8 bytes (e.g. Cyrillic)", async () => {
            const cyrillic80Bytes = "Aa1!" + "а".repeat(38); // 42 chars, 80 UTF-8 bytes
            await request(publicApi)
                .post("/auth/register")
                .send({ email: `cyr-${randomUUID()}@example.com`, password: cyrillic80Bytes })
                .expect(400);
        });

        it("rejects requests without a token", async () => {
            await request(publicApi).get("/users/me").expect(401);
        });
    });

    it("does not keep the duplicate IDX_users_email index", async () => {
        const dataSource = app.get(DataSource);
        const rows: unknown = await dataSource.query(
            `SELECT indexname FROM pg_indexes WHERE tablename = 'users'`
        );
        const names = z
            .array(z.object({ indexname: z.string() }))
            .parse(rows)
            .map((r) => r.indexname);
        expect(names).toContain("UQ_users_email");
        expect(names).not.toContain("IDX_users_email");
    });

    it("returns every validation problem in the standard error shape", async () => {
        const res = await request(publicApi)
            .post("/auth/register")
            .send({ email: "not-an-email", password: "short", role: "admin" })
            .expect(400);
        const { message } = validationError.parse(res.body);
        expect(message).toEqual(
            expect.arrayContaining([
                "property role should not exist",
                "email must be a valid email address",
                "password must be at least 8 characters long",
                "password must contain at least one digit",
            ])
        );
    });
});
