/** Upload batches, retries and job handling in analysis/manager.ts. */
import { AppState } from "react-native";
import type { MusicTrack } from "../../src/data/types";

jest.mock("@/utils/logger", () => ({
    log: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock("expo-file-system", () => ({
    File: Object.assign(jest.fn(), { downloadFileAsync: jest.fn() }),
}));
jest.mock("@/utils/file-utils", () => ({ artworkDirectory: jest.fn(() => "dir") }));

jest.mock("../../src/api/client", () => {
    class ApiError extends Error {
        status: number;
        body: unknown;
        constructor(message: string, status: number, body: unknown = null) {
            super(message);
            this.status = status;
            this.body = body;
        }
        get code() {
            const body = this.body;
            return typeof body === "object" && body !== null && "code" in body
                ? body.code
                : undefined;
        }
    }
    class NetworkError extends Error {}
    const state = { session: true };
    return { ApiError, NetworkError, __state: state, hasSession: jest.fn(() => state.session) };
});

jest.mock("../../src/api/endpoints", () => ({
    analysisApi: {
        enqueue: jest.fn(),
        jobs: jest.fn(() => Promise.resolve([])),
        jobEvents: jest.fn(),
        retry: jest.fn(),
        usage: jest.fn(() => Promise.resolve({ used: 0, limit: 10 })),
        model: jest.fn(() => Promise.resolve({ version: "v1" })),
    },
}));

const mockTracks = new Map<string, MusicTrack>();
jest.mock("../../src/data/db", () => {
    const copy = (t: MusicTrack) => ({ ...t });
    return {
        getTrack: (id: string) => {
            const t = mockTracks.get(id);
            return t ? copy(t) : null;
        },
        getTracksByStatus: (statuses: string[]) =>
            [...mockTracks.values()]
                .filter((t) => statuses.includes(t.analysisStatus ?? "none"))
                .map(copy),
        updateTrack: (id: string, changes: Partial<MusicTrack>) => {
            const t = mockTracks.get(id);
            if (t) mockTracks.set(id, { ...t, ...changes });
        },
        resetAnalysisStatus: (ids: string[], status: MusicTrack["analysisStatus"]) => {
            for (const id of ids) {
                const t = mockTracks.get(id);
                if (t)
                    mockTracks.set(id, {
                        ...t,
                        analysisStatus: status,
                        analysisJobId: undefined,
                        analysisError: undefined,
                    });
            }
        },
        kvGet: () => null,
        kvSet: () => undefined,
    };
});
jest.mock("../../src/data/library", () => ({ applyAnalysisResult: jest.fn() }));
jest.mock("../../src/data/music", () => ({ refreshTracks: jest.fn() }));
jest.mock("../../src/analysis/fragment-io", () => {
    class FragmentError extends Error {
        reason: string;
        constructor(why: string) {
            super(why);
            this.reason = why;
        }
    }
    return {
        FragmentError,
        createFragment: jest.fn((track: MusicTrack) => ({
            uri: `file:///cache/${track.assetId}.mp3`,
            filename: `${track.assetId}.mp3`,
            cleanup: jest.fn(),
        })),
    };
});

jest.spyOn(AppState, "addEventListener").mockImplementation(() => ({ remove: jest.fn() }));

const client = jest.requireMock<{
    ApiError: new (m: string, s: number, b?: unknown) => Error;
    NetworkError: new (m: string) => Error;
    __state: { session: boolean };
}>("../../src/api/client");
const { analysisApi } = jest.requireMock<{
    analysisApi: { enqueue: jest.Mock; jobs: jest.Mock; jobEvents: jest.Mock; retry: jest.Mock };
}>("../../src/api/endpoints");
const { createFragment } = jest.requireMock<{
    createFragment: jest.Mock;
}>("../../src/analysis/fragment-io");
const { applyAnalysisResult } = jest.requireMock<{
    applyAnalysisResult: jest.Mock<void, [MusicTrack, unknown, { partial?: boolean }]>;
}>("../../src/data/library");
const { File } = jest.requireMock<{ File: { downloadFileAsync: jest.Mock } }>("expo-file-system");
const { translate } = jest.requireActual<typeof import("../../src/i18n")>("../../src/i18n");
const manager = jest.requireActual<typeof import("../../src/analysis/manager")>(
    "../../src/analysis/manager"
);

function track(id: string, extra: Partial<MusicTrack> = {}): MusicTrack {
    const t: MusicTrack = {
        assetId: id,
        sourceUri: `file:///music/${id}.mp3`,
        title: id,
        artist: "A",
        duration: 200_000,
        analysisStatus: "none",
        ...extra,
    };
    mockTracks.set(id, t);
    return t;
}

const status = (id: string) => mockTracks.get(id)!.analysisStatus;
const job = (id: string, trackId: string, extra: object = {}) => ({
    id,
    trackId,
    status: "queued",
    error: null,
    fromCache: false,
    fingerprint: null,
    modelVersion: null,
    ...extra,
});
const result = { fingerprint: "fp", model_version: "v1", artwork: null, tags: [] };

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
}

/** The open event stream: `send` delivers a job the way the server announces it. */
let stream: { send: (job: unknown) => void; signal: AbortSignal };

beforeEach(() => {
    jest.useFakeTimers();
    mockTracks.clear();
    analysisApi.jobEvents
        .mockReset()
        .mockImplementation(
            async (
                signal: AbortSignal,
                on: { onOpen: () => Promise<void>; onJob: (job: unknown) => void }
            ) => {
                stream = { send: on.onJob, signal };
                const closed = new Promise<void>((resolve) => {
                    signal.addEventListener("abort", () => resolve());
                });
                await on.onOpen();
                await closed;
            }
        );
    client.__state.session = true;
    analysisApi.enqueue.mockReset();
    analysisApi.jobs.mockReset().mockResolvedValue([]);
    analysisApi.retry.mockReset();
    createFragment.mockClear();
    applyAnalysisResult.mockReset();
    File.downloadFileAsync.mockReset();
    manager.useAnalysisStore.setState({ stopReason: null });
});
afterEach(() => {
    manager.stopFollowingJobs();
    jest.clearAllTimers();
    jest.useRealTimers();
});

describe("analyzeTracks", () => {
    it("queues every track and stores the job of each upload", async () => {
        const tracks = [track("a"), track("b"), track("c")];
        analysisApi.enqueue.mockImplementation((_uri: string, trackId: string) =>
            Promise.resolve(job(`j-${trackId}`, trackId))
        );
        await manager.analyzeTracks(tracks);
        expect(tracks.map((t) => mockTracks.get(t.assetId)!.analysisJobId)).toEqual([
            "j-a",
            "j-b",
            "j-c",
        ]);
        expect(tracks.map((t) => status(t.assetId))).toEqual(["queued", "queued", "queued"]);
    });

    it("stops at the monthly limit and gives the remaining tracks their status back", async () => {
        const tracks = [track("a"), track("b"), track("c"), track("d", { isAnalyzed: true })];
        analysisApi.enqueue.mockRejectedValue(
            new client.ApiError("Limit", 403, { code: "LIMIT_EXCEEDED", used: 5, limit: 5 })
        );
        await manager.analyzeTracks(tracks);
        expect(createFragment.mock.calls.length).toBeLessThanOrEqual(2);
        expect(tracks.map((t) => status(t.assetId))).toEqual(["none", "none", "none", "done"]);
        expect(manager.useAnalysisStore.getState().stopReason).toBe("limit");
    });

    it("stops when the server is unreachable instead of marking every track failed", async () => {
        const tracks = ["a", "b", "c", "d", "e"].map((id) => track(id));
        analysisApi.enqueue.mockRejectedValue(new client.NetworkError("Network request failed"));
        await manager.analyzeTracks(tracks);
        expect(createFragment.mock.calls.length).toBeLessThanOrEqual(2);
        expect(tracks.map((t) => status(t.assetId))).toEqual([
            "none",
            "none",
            "none",
            "none",
            "none",
        ]);
        expect(manager.useAnalysisStore.getState().stopReason).toBe("network");
    });

    it("stops when the session ends during the batch", async () => {
        const tracks = ["a", "b", "c", "d", "e"].map((id) => track(id));
        analysisApi.enqueue.mockImplementation(() => {
            client.__state.session = false; // refresh token rejected -> signed out
            return Promise.reject(new client.ApiError("Unauthorized", 401));
        });
        await manager.analyzeTracks(tracks);
        expect(createFragment.mock.calls.length).toBeLessThanOrEqual(2);
        expect(tracks.map((t) => status(t.assetId))).toEqual([
            "none",
            "none",
            "none",
            "none",
            "none",
        ]);
    });

    it("marks a track whose file cannot be cut as failed with a translated reason", async () => {
        const a = track("a");
        const { FragmentError } = jest.requireMock<{
            FragmentError: new (reason: string) => Error;
        }>("../../src/analysis/fragment-io");
        createFragment.mockImplementationOnce(() => {
            throw new FragmentError("unsupported");
        });
        await manager.analyzeTracks([a]);
        expect(status("a")).toBe("failed");
        expect(mockTracks.get("a")!.analysisError).toBe(translate("uk", "ai.error.unsupported"));
    });

    it("does not upload a track twice when analysis is started again during its upload", async () => {
        const tracks = [track("a"), track("b")];
        const pending = deferred<unknown>();
        analysisApi.enqueue.mockReturnValue(pending.promise);
        const first = manager.analyzeTracks(tracks);
        const second = manager.analyzeTracks(tracks);
        pending.resolve(job("j", "a"));
        await Promise.all([first, second]);
        expect(analysisApi.enqueue).toHaveBeenCalledTimes(2);
    });

    it("forgets the previous job, so its result is not applied while the new upload runs", async () => {
        track("old", { analysisStatus: "queued", analysisJobId: "j-other" });
        const a = track("a", { analysisStatus: "failed", analysisJobId: "j-old" });
        analysisApi.jobs.mockImplementation((ids: string[]) =>
            Promise.resolve(
                ids.map((id) => job(id, id === "j-old" ? "a" : "old", { status: "failed" }))
            )
        );
        const upload = deferred<unknown>();
        analysisApi.enqueue.mockReturnValue(upload.promise);

        manager.followJobs();
        const running = manager.analyzeTracks([a]);
        await jest.advanceTimersByTimeAsync(500); // the stream opens while "a" is being uploaded
        expect(status("a")).toBe("queued");
        expect(analysisApi.jobs.mock.calls.flat(2)).not.toContain("j-old");

        upload.resolve(job("j-new", "a"));
        await running;
    });
});

describe("retryFailed", () => {
    it("stops at the monthly limit instead of uploading the fragments again", async () => {
        const tracks = [
            track("a", { analysisStatus: "failed", analysisJobId: "j-a" }),
            track("b", { analysisStatus: "failed", analysisJobId: "j-b" }),
        ];
        analysisApi.retry.mockRejectedValue(
            new client.ApiError("Limit", 403, { code: "LIMIT_EXCEEDED" })
        );
        await manager.retryFailed(tracks);
        expect(analysisApi.enqueue).not.toHaveBeenCalled();
        expect(manager.useAnalysisStore.getState().stopReason).toBe("limit");
        expect(status("a")).toBe("failed");
    });

    it("uploads again when the server no longer has the fragment", async () => {
        const a = track("a", { analysisStatus: "failed", analysisJobId: "j-a" });
        analysisApi.retry.mockRejectedValue(new client.ApiError("Gone", 410));
        analysisApi.enqueue.mockResolvedValue(job("j-new", "a"));
        await manager.retryFailed([a]);
        expect(analysisApi.enqueue).toHaveBeenCalledTimes(1);
        expect(mockTracks.get("a")!.analysisJobId).toBe("j-new");
    });
});

describe("job results", () => {
    it("gives back tracks whose upload was interrupted (app closed during a batch)", async () => {
        track("a", { analysisStatus: "queued" }); // queued, but never uploaded
        track("b", { analysisStatus: "queued", isAnalyzed: true });
        manager.followJobs();
        await jest.advanceTimersByTimeAsync(500);
        expect(status("a")).toBe("none");
        expect(status("b")).toBe("done");
    });

    it("gives back tracks whose job the server does not know (e.g. another account)", async () => {
        track("a", { analysisStatus: "queued", analysisJobId: "j-foreign" });
        analysisApi.jobs.mockResolvedValue([]);
        manager.followJobs();
        await jest.advanceTimersByTimeAsync(500);
        expect(status("a")).toBe("none");
        expect(mockTracks.get("a")!.analysisJobId).toBeUndefined();

        await jest.advanceTimersByTimeAsync(60_000);
        expect(analysisApi.jobs).toHaveBeenCalledTimes(1);
    });

    it("applies the other results when one result cannot be applied", async () => {
        track("a", { analysisStatus: "processing", analysisJobId: "j-a" });
        track("b", { analysisStatus: "processing", analysisJobId: "j-b" });
        analysisApi.jobs.mockResolvedValue([
            job("j-a", "a", { status: "done", result }),
            job("j-b", "b", { status: "done", result }),
        ]);
        applyAnalysisResult.mockImplementation((t: MusicTrack) => {
            if (t.assetId === "a") throw new TypeError("result.themes is undefined");
            mockTracks.set(t.assetId, { ...t, analysisStatus: "done", isAnalyzed: true });
        });
        manager.followJobs();
        await jest.advanceTimersByTimeAsync(500);
        expect(status("b")).toBe("done");
        expect(status("a")).toBe("failed");
    });

    it("shows a translated message for a job that failed on the server", async () => {
        track("a", { analysisStatus: "processing", analysisJobId: "j-a" });
        analysisApi.jobs.mockResolvedValue([
            job("j-a", "a", { status: "failed", error: "WorkerError: 500 Internal Server Error" }),
        ]);
        manager.followJobs();
        await jest.advanceTimersByTimeAsync(500);
        expect(status("a")).toBe("failed");
        expect(mockTracks.get("a")!.analysisError).toBe(translate("uk", "ai.error.server"));
    });

    it("applies a result to the track as it is after the artwork download", async () => {
        track("a", { analysisStatus: "processing", analysisJobId: "j-a" });
        const download = deferred<{ uri: string }>();
        File.downloadFileAsync.mockReturnValue(download.promise);
        analysisApi.jobs.mockResolvedValue([
            job("j-a", "a", {
                status: "done",
                result: { ...result, artwork: "https://covers.test/a.jpg" },
            }),
        ]);
        manager.followJobs();
        await jest.advanceTimersByTimeAsync(500);
        // The user renames the track while the cover is downloading.
        mockTracks.set("a", { ...mockTracks.get("a")!, title: "Mine", userEdited: ["title"] });
        download.resolve({ uri: "file:///art.jpg" });
        await jest.advanceTimersByTimeAsync(0);
        expect(applyAnalysisResult).toHaveBeenCalledTimes(1);
        const [applied] = applyAnalysisResult.mock.calls[0] ?? [];
        expect(applied).toMatchObject({ userEdited: ["title"] });
    });

    describe("sent by the server", () => {
        const withCover = { ...result, artwork: "https://covers.test/a.jpg" };
        beforeEach(() => {
            File.downloadFileAsync.mockResolvedValue({ uri: "file:///art.jpg" });
            applyAnalysisResult.mockImplementation((t, _result, meta) => {
                mockTracks.set(t.assetId, {
                    ...t,
                    isAnalyzed: true,
                    analysisStatus: meta.partial ? "processing" : "done",
                });
            });
        });

        it("shows the first stage, then completes it without loading the cover again", async () => {
            track("a", { analysisStatus: "queued", analysisJobId: "j-a" });
            analysisApi.jobs.mockResolvedValue([job("j-a", "a")]);
            manager.followJobs();
            await jest.advanceTimersByTimeAsync(0);

            stream.send(job("j-a", "a", { status: "processing" }));
            stream.send(job("j-a", "a", { status: "processing", result: withCover }));
            await jest.advanceTimersByTimeAsync(0);
            expect(applyAnalysisResult.mock.lastCall?.[2]).toMatchObject({
                partial: true,
                artwork: "file:///art.jpg",
            });
            expect(stream.signal.aborted).toBe(false);

            stream.send(job("j-a", "a", { status: "done", result: withCover }));
            await jest.advanceTimersByTimeAsync(0);
            expect(applyAnalysisResult).toHaveBeenCalledTimes(2);
            expect(applyAnalysisResult.mock.lastCall?.[2]).toMatchObject({ partial: false });
            expect(File.downloadFileAsync).toHaveBeenCalledTimes(1);
            expect(status("a")).toBe("done");
            // Nothing is pending any more: the connection is closed.
            expect(stream.signal.aborted).toBe(true);
        });

        it("applies stages in order even when the first one waits for its cover", async () => {
            track("a", { analysisStatus: "processing", analysisJobId: "j-a" });
            analysisApi.jobs.mockResolvedValue([job("j-a", "a", { status: "processing" })]);
            const cover = deferred<{ uri: string }>();
            File.downloadFileAsync.mockReturnValue(cover.promise);
            manager.followJobs();
            await jest.advanceTimersByTimeAsync(0);

            stream.send(job("j-a", "a", { status: "processing", result: withCover }));
            stream.send(job("j-a", "a", { status: "done", result: withCover }));
            await jest.advanceTimersByTimeAsync(0);
            cover.resolve({ uri: "file:///art.jpg" });
            await jest.advanceTimersByTimeAsync(0);

            expect(applyAnalysisResult.mock.calls.map(([, , meta]) => meta.partial)).toEqual([
                true,
                false,
            ]);
            expect(status("a")).toBe("done");
        });

        it("goes on with the next job when the screen cannot be refreshed", async () => {
            track("a", { analysisStatus: "processing", analysisJobId: "j-a" });
            track("b", { analysisStatus: "processing", analysisJobId: "j-b" });
            analysisApi.jobs.mockResolvedValue([job("j-a", "a"), job("j-b", "b")]);
            manager.followJobs();
            await jest.advanceTimersByTimeAsync(0);
            const { refreshTracks } = jest.requireMock<{ refreshTracks: jest.Mock }>(
                "../../src/data/music"
            );
            refreshTracks.mockImplementationOnce(() => {
                throw new Error("database is locked");
            });

            stream.send(job("j-a", "a", { status: "done", result }));
            stream.send(job("j-b", "b", { status: "done", result }));
            await jest.advanceTimersByTimeAsync(0);
            expect(status("b")).toBe("done");
        });

        it("keeps a result that arrives before the answer to its upload", async () => {
            track("first", { analysisStatus: "processing", analysisJobId: "j-first" });
            analysisApi.jobs.mockResolvedValue([job("j-first", "first")]);
            manager.followJobs();
            await jest.advanceTimersByTimeAsync(0);
            const upload = deferred<unknown>();
            analysisApi.enqueue.mockReturnValue(upload.promise);
            const running = manager.analyzeTracks([track("a")]);
            await jest.advanceTimersByTimeAsync(0);

            stream.send(job("j-a", "a", { status: "done", result }));
            await jest.advanceTimersByTimeAsync(0);
            expect(status("a")).toBe("queued");

            upload.resolve(job("j-a", "a"));
            await running;
            await jest.advanceTimersByTimeAsync(0);
            expect(status("a")).toBe("done");
        });
    });
});
