/** When analysis/manager.ts keeps the stream of job events open. */
import { AppState, type AppStateStatus } from "react-native";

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
        jobEvents: jest.fn(),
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

const appStateListeners: ((state: AppStateStatus) => void)[] = [];
jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    appStateListeners.push(listener);
    return {
        remove: () => {
            const i = appStateListeners.indexOf(listener);
            if (i >= 0) appStateListeners.splice(i, 1);
        },
    };
});

const client = jest.requireMock<{
    ApiError: new (m: string, s: number) => Error;
    NetworkError: new (m: string) => Error;
    __state: { session: boolean };
}>("../../src/api/client");
const { analysisApi } = jest.requireMock<{
    analysisApi: { jobs: jest.Mock; jobEvents: jest.Mock; usage: jest.Mock };
}>("../../src/api/endpoints");
const db = jest.requireMock<{ getTracksByStatus: jest.Mock }>("../../src/data/db");
const manager = jest.requireActual<typeof import("../../src/analysis/manager")>(
    "../../src/analysis/manager"
);

const pendingTrack = { assetId: "a1", analysisJobId: "j1", analysisStatus: "queued" };
/** The server still knows the job and it is not finished. */
const pendingJob = { id: "j1", trackId: "a1", status: "queued" };

function setAppState(state: AppStateStatus) {
    for (const l of [...appStateListeners]) l(state);
}

type Stream = { signal: AbortSignal; end: () => void };
const streams: Stream[] = [];
/** A server that accepts the connection and keeps it open until either side ends it. */
const acceptStream = async (signal: AbortSignal, on: { onOpen: () => Promise<void> }) => {
    const ended = new Promise<void>((resolve) => {
        streams.push({ signal, end: resolve });
        signal.addEventListener("abort", () => resolve());
    });
    await on.onOpen();
    await ended;
};
const lastStream = () => streams.at(-1)!;

describe("followJobs", () => {
    beforeEach(() => {
        jest.useFakeTimers();
        streams.length = 0;
        client.__state.session = true;
        db.getTracksByStatus.mockReturnValue([pendingTrack]);
        analysisApi.jobs.mockResolvedValue([pendingJob]);
        analysisApi.jobEvents.mockReset().mockImplementation(acceptStream);
    });

    afterEach(() => {
        manager.stopFollowingJobs();
        jest.clearAllTimers();
        jest.useRealTimers();
    });

    it("asks for the jobs once and then waits for the server to speak", async () => {
        manager.followJobs();
        manager.followJobs();
        await jest.advanceTimersByTimeAsync(5 * 60_000);
        expect(analysisApi.jobEvents).toHaveBeenCalledTimes(1);
        expect(analysisApi.jobs).toHaveBeenCalledTimes(1);
        expect(lastStream().signal.aborted).toBe(false);
    });

    it("connects again and catches up when the stream ends while jobs are pending", async () => {
        manager.followJobs();
        await jest.advanceTimersByTimeAsync(0);
        lastStream().end();
        await jest.advanceTimersByTimeAsync(1000);
        expect(analysisApi.jobEvents).toHaveBeenCalledTimes(2);
        expect(analysisApi.jobs).toHaveBeenCalledTimes(2);
    });

    it("backs off while the server cannot be reached (capped at 60 s)", async () => {
        analysisApi.jobEvents.mockRejectedValue(new client.NetworkError("offline"));
        manager.followJobs();
        await jest.advanceTimersByTimeAsync(0); // fails, next in 2 s
        await jest.advanceTimersByTimeAsync(2000); // fails, next in 4 s
        expect(analysisApi.jobEvents).toHaveBeenCalledTimes(2);
        await jest.advanceTimersByTimeAsync(4000);
        expect(analysisApi.jobEvents).toHaveBeenCalledTimes(3);

        await jest.advanceTimersByTimeAsync(600_000); // 8 + 16 + 32 s, then every 60 s
        const calls = analysisApi.jobEvents.mock.calls.length;
        expect(calls).toBeGreaterThanOrEqual(13);
        expect(calls).toBeLessThanOrEqual(16);
    });

    it("closes the stream in the background and opens a new one in the foreground", async () => {
        manager.followJobs();
        await jest.advanceTimersByTimeAsync(0);
        setAppState("background");
        expect(lastStream().signal.aborted).toBe(true);
        await jest.advanceTimersByTimeAsync(60_000);
        expect(analysisApi.jobEvents).toHaveBeenCalledTimes(1);

        setAppState("active");
        await jest.advanceTimersByTimeAsync(500);
        expect(analysisApi.jobEvents).toHaveBeenCalledTimes(2);
    });

    it("opens no stream when nothing is pending", async () => {
        db.getTracksByStatus.mockReturnValue([]);
        manager.followJobs();
        await jest.advanceTimersByTimeAsync(60_000);
        expect(analysisApi.jobEvents).not.toHaveBeenCalled();
        expect(analysisApi.usage).toHaveBeenCalled();
    });

    it("stops when the session ends", async () => {
        manager.followJobs();
        await jest.advanceTimersByTimeAsync(0);
        client.__state.session = false;
        lastStream().end();
        await jest.advanceTimersByTimeAsync(60_000);
        expect(analysisApi.jobEvents).toHaveBeenCalledTimes(1);
    });

    it("stopFollowingJobs closes the stream for good", async () => {
        manager.followJobs();
        await jest.advanceTimersByTimeAsync(0);
        manager.stopFollowingJobs();
        expect(lastStream().signal.aborted).toBe(true);
        await jest.advanceTimersByTimeAsync(60_000);
        expect(analysisApi.jobEvents).toHaveBeenCalledTimes(1);
    });
});
