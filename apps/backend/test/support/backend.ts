import { randomUUID } from "crypto";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import { vi } from "vitest";
import { AppModule } from "../../src/app.module";
import { configureAndListen } from "../../src/app.setup";
import { AiWorkerClient, type WorkerAnalysisResult } from "../../src/ai-worker/ai-worker.client";
import { AuthService } from "../../src/auth/auth.service";
import { UsersService } from "../../src/users/users.service";

/** The AI worker as the backend sees it; every call is a mock the test can program. */
export function fakeWorker() {
    return {
        fingerprint: vi.fn(),
        analyze: vi.fn(),
        themes: vi.fn(),
        listModels: vi.fn().mockResolvedValue([]),
        exportModel: vi.fn(),
        uploadModel: vi.fn(),
        lookupNames: vi.fn(),
        train: vi.fn(),
    };
}

export type FakeWorker = ReturnType<typeof fakeWorker>;

export function analysisResult(fingerprint: string): WorkerAnalysisResult {
    return {
        fingerprint,
        model_version: "v1",
        genre: "rock",
        embedding: [1, 0],
        features: [0.5],
        processing_ms: 5,
        title: "Song",
    };
}

/**
 * The whole backend against the PostgreSQL in DATABASE_URL, with a fake AI worker, listening on
 * free ports. Each test file gets its own app; data of different tests is kept apart by using a
 * new user per test.
 */
export async function startBackend() {
    const worker = fakeWorker();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(AiWorkerClient)
        .useValue(worker)
        .compile();
    const app = moduleRef.createNestApplication<NestExpressApplication>();
    const running = await configureAndListen(app, { publicPort: 0, adminPort: 0 });
    const users = app.get(UsersService);
    const auth = app.get(AuthService);

    return {
        app,
        worker,
        publicApi: `http://127.0.0.1:${running.publicPort}`,
        adminApi: `http://127.0.0.1:${running.adminPort}`,
        /** A new account; `limit` is its monthly analysis limit. */
        async newUser(limit = 100) {
            const user = await users.create(`test-${randomUUID()}@example.com`, "TestPass123");
            return (await users.update(user.id, { monthlyAnalysisLimit: limit })) ?? user;
        },
        /** Signs `user` in on a new device (no HTTP: the login route is rate limited). */
        signIn(user: Awaited<ReturnType<typeof users.create>>) {
            return auth.login(user, { headers: {}, ip: "127.0.0.1" });
        },
        async close() {
            await new Promise<void>((resolve, reject) =>
                running.adminServer.close((error) => (error ? reject(error) : resolve()))
            );
            await app.close();
        },
    };
}

export type Backend = Awaited<ReturnType<typeof startBackend>>;
