/** Job-status polling in analysis/manager.ts (REQ 15). */
import { AppState } from "react-native";

jest.mock("@/utils/logger", () => ({
    log: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock("expo-file-system", () => ({ Directory: jest.fn(), File: jest.fn(), Paths: {} }));

jest.mock("../../src/api/client", () => {
    class ApiError extends Error {
        status: number;
        body: unknown;
        constructor(message: string, status: number, body: unknown = null) {
            super(message);
            this.status = status;
            this.body = body;
        }
    }
    class NetworkError extends Error {}
    const state = { session: true };
    return { ApiError, NetworkError, __state: state, hasSession: jest.fn(() => state.session) };
});

jest.mock("../../src/api/endpoints", () => ({
    analysisApi: {
        jobs: jest.fn(),
        usage: jest.fn(() => Promise.resolve({})),
        model: jest.fn(() => Promise.resolve({ version: "v1" })),
    },
}));

jest.mock("../../src/data/db", () => ({
    getTrack: jest.fn(() => null),
    getTracksByStatus: jest.fn(),
    updateTrack: jest.fn(),
    resetAnalysisStatus: jest.fn(),
}));
jest.mock("../../src/data/library", () => ({ applyAnalysisResult: jest.fn() }));
jest.mock("../../src/data/music", () => ({ refreshTracks: jest.fn() }));
jest.mock("../../src/analysis/fragment-io", () => ({ createFragment: jest.fn() }));

const appStateListeners: ((state: string) => void)[] = [];
jest.spyOn(AppState, "addEventListener").mockImplementation(((
    _type: string,
    listener: (state: string) => void
) => {
    appStateListeners.push(listener);
    return {
        remove: () => {
            const i = appStateListeners.indexOf(listener);
            if (i >= 0) appStateListeners.splice(i, 1);
        },
    };
}) as unknown as typeof AppState.addEventListener);

/* eslint-disable @typescript-eslint/no-require-imports */
const client = require("../../src/api/client") as {
    ApiError: new (m: string, s: number) => Error;
    NetworkError: new (m: string) => Error;
    __state: { session: boolean };
};
const { analysisApi } = require("../../src/api/endpoints") as {
    analysisApi: { jobs: jest.Mock; usage: jest.Mock; model: jest.Mock };
};
const db = require("../../src/data/db") as { getTracksByStatus: jest.Mock };
const manager =
    require("../../src/analysis/manager") as typeof import("../../src/analysis/manager");
/* eslint-enable @typescript-eslint/no-require-imports */

const pendingTrack = { assetId: "a1", analysisJobId: "j1", analysisStatus: "queued" };
/** The server still knows the job and it is not finished. */
const pendingJob = { id: "j1", trackId: "a1", status: "queued" };

function setAppState(state: string) {
    for (const l of [...appStateListeners]) l(state);
}

describe("startPolling", () => {
    beforeEach(() => {
        jest.useFakeTimers();
        client.__state.session = true;
        db.getTracksByStatus.mockReturnValue([pendingTrack]);
        analysisApi.jobs.mockResolvedValue([pendingJob]);
    });

    afterEach(() => {
        manager.stopPolling();
        jest.clearAllTimers();
        jest.useRealTimers();
    });

    it("polls every few seconds while jobs are pending", async () => {
        manager.startPolling();
        await jest.advanceTimersByTimeAsync(500);
        expect(analysisApi.jobs).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(3000);
        expect(analysisApi.jobs).toHaveBeenCalledTimes(2);
    });

    it("stops when the session ends", async () => {
        manager.startPolling();
        await jest.advanceTimersByTimeAsync(500);
        expect(analysisApi.jobs).toHaveBeenCalledTimes(1);

        // e.g. refresh token rejected during the request -> tokens cleared
        client.__state.session = false;
        analysisApi.jobs.mockRejectedValue(new client.ApiError("Unauthorized", 401));
        await jest.advanceTimersByTimeAsync(60_000);
        expect(analysisApi.jobs.mock.calls.length).toBeLessThanOrEqual(2);
    });

    it("backs off exponentially on errors (capped at 60 s) and resets after success", async () => {
        analysisApi.jobs.mockRejectedValue(new client.NetworkError("offline"));
        manager.startPolling();
        await jest.advanceTimersByTimeAsync(500); // 1st call fails
        await jest.advanceTimersByTimeAsync(5999);
        expect(analysisApi.jobs).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(1); // +6 s
        expect(analysisApi.jobs).toHaveBeenCalledTimes(2);
        await jest.advanceTimersByTimeAsync(12_000); // +12 s
        expect(analysisApi.jobs).toHaveBeenCalledTimes(3);

        // Ten minutes of failures stay within the 60 s cap: ~ 24+48+60*9 s.
        await jest.advanceTimersByTimeAsync(600_000);
        const calls = analysisApi.jobs.mock.calls.length;
        expect(calls).toBeGreaterThanOrEqual(12);
        expect(calls).toBeLessThanOrEqual(15);

        analysisApi.jobs.mockResolvedValue([pendingJob]);
        await jest.advanceTimersByTimeAsync(60_000);
        const afterSuccess = analysisApi.jobs.mock.calls.length;
        await jest.advanceTimersByTimeAsync(3000);
        expect(analysisApi.jobs.mock.calls.length).toBe(afterSuccess + 1);
    });

    it("pauses in the background and resumes in the foreground", async () => {
        manager.startPolling();
        await jest.advanceTimersByTimeAsync(500);
        expect(analysisApi.jobs).toHaveBeenCalledTimes(1);

        setAppState("background");
        await jest.advanceTimersByTimeAsync(60_000);
        expect(analysisApi.jobs).toHaveBeenCalledTimes(1);

        setAppState("active");
        await jest.advanceTimersByTimeAsync(500);
        expect(analysisApi.jobs).toHaveBeenCalledTimes(2);
        await jest.advanceTimersByTimeAsync(3000);
        expect(analysisApi.jobs).toHaveBeenCalledTimes(3);
    });

    it("does not start a second loop when called again while running", async () => {
        manager.startPolling();
        await jest.advanceTimersByTimeAsync(500);
        manager.startPolling();
        await jest.advanceTimersByTimeAsync(3000);
        expect(analysisApi.jobs).toHaveBeenCalledTimes(2);
    });

    it("stops once nothing is pending", async () => {
        manager.startPolling();
        await jest.advanceTimersByTimeAsync(500);
        db.getTracksByStatus.mockReturnValue([]);
        await jest.advanceTimersByTimeAsync(3000);
        expect(analysisApi.usage).toHaveBeenCalled();
        db.getTracksByStatus.mockReturnValue([pendingTrack]);
        await jest.advanceTimersByTimeAsync(60_000);
        expect(analysisApi.jobs).toHaveBeenCalledTimes(1);
    });

    it("stopPolling cancels the loop", async () => {
        manager.startPolling();
        await jest.advanceTimersByTimeAsync(500);
        manager.stopPolling();
        await jest.advanceTimersByTimeAsync(60_000);
        expect(analysisApi.jobs).toHaveBeenCalledTimes(1);
    });
});
