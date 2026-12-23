import { HttpException } from "@nestjs/common";
import request from "supertest";
import { DataSource } from "typeorm";
import { z } from "zod";
import { AuthService } from "../src/auth/auth.service";
import { FREE_ATTEMPTS } from "../src/auth/login-lockout";
import { Session } from "../src/sessions/entities/session.entity";
import { UsersService } from "../src/users/users.service";
import { startBackend, type Backend } from "./support/backend";

const tokenPair = z.object({ accessToken: z.string(), refreshToken: z.string() });
const deviceList = z.object({ sessions: z.array(z.object({ current: z.boolean() })) });
const errorCode = z.object({ code: z.string() });

/** Sign-in, token rotation, lockout and the device list against PostgreSQL. */
describe("accounts (PostgreSQL)", () => {
    let backend: Backend;
    let auth: AuthService;
    let users: UsersService;
    let dataSource: DataSource;

    beforeAll(async () => {
        backend = await startBackend();
        auth = backend.app.get(AuthService);
        users = backend.app.get(UsersService);
        dataSource = backend.app.get(DataSource);
    });
    afterAll(() => backend.close());

    const refresh = (refreshToken: string) =>
        request(backend.publicApi).post("/auth/refresh").auth(refreshToken, { type: "bearer" });

    describe("refresh tokens", () => {
        it("rotates the pair; the old refresh token stops working", async () => {
            const tokens = await backend.signIn(await backend.newUser());

            const rotated = await refresh(tokens.refreshToken).expect(200);

            expect(tokenPair.parse(rotated.body).refreshToken).not.toBe(tokens.refreshToken);
            await refresh(tokenPair.parse(rotated.body).refreshToken).expect(200);
        });

        it("ends the session when a rotated-out token is replayed", async () => {
            const tokens = await backend.signIn(await backend.newUser());
            const rotated = await refresh(tokens.refreshToken).expect(200);

            await refresh(tokens.refreshToken).expect(401);

            // The replay may come from a thief: the legitimate holder is signed out too.
            await refresh(tokenPair.parse(rotated.body).refreshToken).expect(401);
        });

        it("cannot refresh or use the access token after logout", async () => {
            const tokens = await backend.signIn(await backend.newUser());

            await request(backend.publicApi)
                .post("/auth/logout")
                .auth(tokens.accessToken, { type: "bearer" })
                .expect(200);

            await request(backend.publicApi)
                .get("/auth/me")
                .auth(tokens.accessToken, { type: "bearer" })
                .expect(401);
            await refresh(tokens.refreshToken).expect(401);
        });

        it("does not allow two concurrent refreshes with the same single-use token", async () => {
            const tokens = await backend.signIn(await backend.newUser());

            const [first, second] = await Promise.all([
                refresh(tokens.refreshToken),
                refresh(tokens.refreshToken),
            ]);

            expect([first.status, second.status].sort()).toEqual([200, 401]);
        });

        it("refuses a blocked account and ends its session", async () => {
            const user = await backend.newUser();
            const tokens = await backend.signIn(user);
            await users.update(user.id, { isBlocked: true });

            await refresh(tokens.refreshToken).expect(403);

            await users.update(user.id, { isBlocked: false });
            await refresh(tokens.refreshToken).expect(401);
        });
    });

    describe("blocked accounts", () => {
        it("refuses to sign in a blocked account with the right password and opens no session", async () => {
            const user = await backend.newUser();
            await users.update(user.id, { isBlocked: true });
            const sessions = () => dataSource.getRepository(Session).countBy({ userId: user.id });

            await expect(auth.validateUser(user.email, "TestPass123")).rejects.toMatchObject({
                status: 403,
            });
            expect(await sessions()).toBe(0);
        });

        it("answers a wrong password for a blocked account like any wrong password", async () => {
            const user = await backend.newUser();
            await users.update(user.id, { isBlocked: true });

            expect(await auth.validateUser(user.email, "Wrong123")).toBeNull();
        });
    });

    describe("password guessing", () => {
        it(`locks the account after ${FREE_ATTEMPTS} wrong passwords, even for the right one`, async () => {
            const user = await backend.newUser();
            for (let i = 1; i < FREE_ATTEMPTS; i++) {
                expect(await auth.validateUser(user.email, "Wrong123")).toBeNull();
            }

            const locked = auth.validateUser(user.email, "Wrong123");
            await expect(locked).rejects.toThrow(HttpException);
            await expect(locked).rejects.toMatchObject({ status: 429 });
            await expect(auth.validateUser(user.email, "TestPass123")).rejects.toMatchObject({
                status: 429,
            });
        });

        it("forgets earlier failures after a successful login", async () => {
            const user = await backend.newUser();
            for (let i = 1; i < FREE_ATTEMPTS; i++) await auth.validateUser(user.email, "Wrong1");

            expect(
                await auth.validateUser(` ${user.email.toUpperCase()} `, "TestPass123")
            ).not.toBeNull();

            expect((await users.findById(user.id))?.failedLoginCount).toBe(0);
        });

        it("answers an unknown e-mail like a wrong password", async () => {
            expect(await auth.validateUser("nobody@example.com", "TestPass123")).toBeNull();
        });
    });

    describe("devices", () => {
        const sessions = (accessToken: string) =>
            request(backend.publicApi).get("/auth/sessions").auth(accessToken, { type: "bearer" });
        const ageSessions = (userId: string, createdAt: Date) =>
            dataSource.getRepository(Session).update({ userId }, { createdAt });

        it("lists the user's devices, this one first", async () => {
            const user = await backend.newUser();
            await backend.signIn(user);
            const current = await backend.signIn(user);

            const list = await sessions(current.accessToken).expect(200);

            expect(deviceList.parse(list.body).sessions).toHaveLength(2);
            expect(deviceList.parse(list.body).sessions[0]?.current).toBe(true);
        });

        it("refuses to end other devices from a session younger than a day", async () => {
            const user = await backend.newUser();
            await backend.signIn(user);
            const current = await backend.signIn(user);

            const refused = await request(backend.publicApi)
                .delete("/auth/sessions")
                .auth(current.accessToken, { type: "bearer" })
                .expect(403);

            expect(errorCode.parse(refused.body).code).toBe("SESSION_TOO_NEW");
        });

        it("ends every other device from a session older than a day", async () => {
            const user = await backend.newUser();
            const other = await backend.signIn(user);
            const current = await backend.signIn(user);
            await ageSessions(user.id, new Date(Date.now() - 25 * 60 * 60_000));

            await request(backend.publicApi)
                .delete("/auth/sessions")
                .auth(current.accessToken, { type: "bearer" })
                .expect(200);

            await refresh(other.refreshToken).expect(401);
            const list = await sessions(current.accessToken).expect(200);
            expect(deviceList.parse(list.body).sessions).toHaveLength(1);
        });
    });

    it("moves a push token to the account that registers it last", async () => {
        const [first, second] = [await backend.newUser(), await backend.newUser()];

        await users.setPushToken(first.id, "device-token");
        await users.setPushToken(second.id, "device-token");

        expect((await users.findById(first.id))?.pushToken).toBeNull();
        expect((await users.findById(second.id))?.pushToken).toBe("device-token");
    });
});
