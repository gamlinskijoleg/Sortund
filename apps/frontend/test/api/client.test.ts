/** HTTP client: timeouts, token storage races, token refresh, uploads, response validation. */
import { z } from "zod";

jest.mock("@/utils/logger", () => ({
    log: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const mockStore = new Map<string, string>();
const mockGetItem = jest.fn((key: string) => Promise.resolve(mockStore.get(key) ?? null));
jest.mock("expo-secure-store", () => ({
    getItemAsync: (key: string) => mockGetItem(key),
    setItemAsync: (key: string, value: string) => {
        mockStore.set(key, value);
        return Promise.resolve();
    },
    deleteItemAsync: (key: string) => {
        mockStore.delete(key);
        return Promise.resolve();
    },
}));

const mockUpload = jest.fn();
jest.mock("expo-file-system", () => ({
    File: jest.fn().mockImplementation(() => ({ upload: mockUpload })),
    UploadType: { MULTIPART: 1 },
}));

const mockStreamingFetch = jest.fn<
    Promise<unknown>,
    [string, { headers: Record<string, string>; signal: AbortSignal }]
>();
jest.mock("expo/fetch", () => ({
    fetch: mockStreamingFetch,
}));

type Client = typeof import("../../src/api/client");
type Endpoints = typeof import("../../src/api/endpoints");

const userSchema = z.object({ id: z.string() });

function json(status: number, body: unknown): Response {
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
}

/** A request that never answers but honours its abort signal (as React Native's fetch does). */
function hangingFetch(_url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("Aborted")));
    });
}

const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit | undefined]>();
let client: Client;

beforeEach(() => {
    jest.resetModules();
    jest.useRealTimers();
    mockStore.clear();
    mockGetItem.mockClear();
    mockUpload.mockReset();
    mockStreamingFetch.mockReset();
    fetchMock.mockReset();
    globalThis.fetch = fetchMock;
    process.env.EXPO_PUBLIC_API_URL = "https://api.test/";
    client = jest.requireActual<Client>("../../src/api/client");
});

const authHeader = (call: number) =>
    new Headers(fetchMock.mock.calls[call]?.[1]?.headers).get("Authorization");

describe("api()", () => {
    it("fails with a NetworkError when the server does not answer in time", async () => {
        jest.useFakeTimers();
        fetchMock.mockImplementation(hangingFetch);
        const request = client.api("/users/me", userSchema, { auth: false });
        const outcome = expect(request).rejects.toBeInstanceOf(client.NetworkError);
        await jest.advanceTimersByTimeAsync(30_000);
        await outcome;
    });

    it("refreshes an expired access token once and repeats the request", async () => {
        await client.saveTokens({ accessToken: "a1", refreshToken: "r1" });
        fetchMock
            .mockResolvedValueOnce(json(401, { message: "Unauthorized" }))
            .mockResolvedValueOnce(json(200, { accessToken: "a2", refreshToken: "r2" }))
            .mockResolvedValueOnce(json(200, { id: "u1" }));
        await expect(client.api("/users/me", userSchema)).resolves.toEqual({ id: "u1" });
        expect(authHeader(1)).toBe("Bearer r1");
        expect(authHeader(2)).toBe("Bearer a2");
        expect(mockStore.get("sortund.refreshToken")).toBe("r2");
    });

    it("ends the session when the refresh token is rejected", async () => {
        const expired = jest.fn();
        client.setSessionExpiredHandler(expired);
        await client.saveTokens({ accessToken: "a1", refreshToken: "r1" });
        fetchMock
            .mockResolvedValueOnce(json(401, {}))
            .mockResolvedValueOnce(json(401, { message: "Session expired" }));
        await expect(client.api("/users/me", userSchema)).rejects.toMatchObject({ status: 401 });
        expect(expired).toHaveBeenCalledTimes(1);
        expect(client.hasSession()).toBe(false);
    });

    it("reports a server error during the refresh as such, not as an expired session", async () => {
        const expired = jest.fn();
        client.setSessionExpiredHandler(expired);
        await client.saveTokens({ accessToken: "a1", refreshToken: "r1" });
        fetchMock
            .mockResolvedValueOnce(json(401, {}))
            .mockResolvedValueOnce(json(502, { message: "Bad gateway" }));
        await expect(client.api("/users/me", userSchema)).rejects.toMatchObject({ status: 502 });
        expect(expired).not.toHaveBeenCalled();
        expect(client.hasSession()).toBe(true);
    });

    it("does not bring a session back when a refresh finishes after logout", async () => {
        await client.saveTokens({ accessToken: "a1", refreshToken: "r1" });
        let answer!: (r: Response) => void;
        fetchMock.mockReturnValueOnce(new Promise<Response>((r) => (answer = r)));
        const refresh = client.refreshTokens();
        await client.saveTokens(null); // logout while the refresh is on the way
        answer(json(200, { accessToken: "a2", refreshToken: "r2" }));
        await refresh.catch(() => undefined);
        expect(client.hasSession()).toBe(false);
        expect(mockStore.has("sortund.refreshToken")).toBe(false);
    });

    it("keeps tokens saved while the stored ones were still being loaded", async () => {
        mockStore.set("sortund.accessToken", "old-a");
        mockStore.set("sortund.refreshToken", "old-r");
        let release!: () => void;
        const gate = new Promise<void>((r) => (release = r));
        mockGetItem.mockImplementation(async () => {
            await gate;
            return null;
        });
        const loading = client.loadTokens();
        await client.saveTokens({ accessToken: "new-a", refreshToken: "new-r" });
        release();
        await loading;
        expect(client.hasSession()).toBe(true);
    });

    it("rejects a successful answer of the wrong shape with InvalidResponseError", async () => {
        fetchMock.mockResolvedValueOnce(json(200, { id: 42 }));
        const error: unknown = await client
            .api("/users/me", userSchema, { auth: false })
            .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(client.InvalidResponseError);
        // Callers treat it like any other server error.
        expect(error).toBeInstanceOf(client.ApiError);
        expect(error).toMatchObject({ status: 200 });
    });

    it("treats a refresh answer without both tokens as a server error", async () => {
        await client.saveTokens({ accessToken: "a1", refreshToken: "r1" });
        fetchMock.mockResolvedValueOnce(json(200, { accessToken: "a2" }));
        await expect(client.refreshTokens()).rejects.toBeInstanceOf(client.ApiError);
        expect(client.hasSession()).toBe(true);
    });
});

describe("uploadFile()", () => {
    it("fails with a NetworkError when the upload does not finish in time", async () => {
        jest.useFakeTimers();
        await client.saveTokens({ accessToken: "a1", refreshToken: "r1" });
        mockUpload.mockImplementation(
            (_url: string, options: { signal?: AbortSignal }) =>
                new Promise((_resolve, reject) => {
                    options.signal?.addEventListener("abort", () => reject(new Error("Aborted")));
                })
        );
        const upload = client.uploadFile("/analysis/jobs", userSchema, "file:///f.mp3", {});
        const outcome = expect(upload).rejects.toBeInstanceOf(client.NetworkError);
        await jest.advanceTimersByTimeAsync(10 * 60_000);
        await outcome;
    });

    it("parses the JSON answer and maps HTTP errors to ApiError", async () => {
        await client.saveTokens({ accessToken: "a1", refreshToken: "r1" });
        mockUpload.mockResolvedValueOnce({ status: 201, body: '{"id":"j1"}', headers: {} });
        await expect(
            client.uploadFile("/analysis/jobs", userSchema, "file:///f.mp3", {})
        ).resolves.toEqual({ id: "j1" });
        mockUpload.mockResolvedValueOnce({
            status: 403,
            body: '{"code":"LIMIT_EXCEEDED","used":3,"limit":3}',
            headers: {},
        });
        const error: unknown = await client
            .uploadFile("/analysis/jobs", userSchema, "file:///f.mp3", {})
            .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(client.ApiError);
        expect(error instanceof client.ApiError && error.code).toBe("LIMIT_EXCEEDED");
    });
});

describe("listenToEvents()", () => {
    /** An open stream the test feeds; it breaks on abort, as Expo's fetch does. */
    function openStream() {
        let body!: ReadableStreamDefaultController<Uint8Array>;
        const stream = new ReadableStream<Uint8Array>({
            start: (c) => {
                body = c;
            },
        });
        mockStreamingFetch.mockImplementation((_url: string, init: { signal: AbortSignal }) => {
            init.signal.addEventListener("abort", () => body.error(new Error("Aborted")));
            return Promise.resolve({ status: 200, body: stream });
        });
        return body;
    }
    const callbacks = () => ({
        onOpen: jest.fn(() => Promise.resolve()),
        onEvent: jest.fn(),
    });
    beforeEach(() => client.saveTokens({ accessToken: "a1", refreshToken: "r1" }));

    it("passes events on once subscribed, also when a letter is split between chunks", async () => {
        const body = openStream();
        const on = callbacks();
        const listening = client.listenToEvents("/events", new AbortController().signal, on);
        const bytes = new TextEncoder().encode("event: job\ndata: Обійми\n\n");
        body.enqueue(bytes.slice(0, 18)); // ends inside "О"
        body.enqueue(bytes.slice(18));
        body.close();
        await listening;

        expect(on.onEvent.mock.calls).toEqual([[{ type: "job", data: "Обійми" }]]);
        expect(on.onOpen.mock.invocationCallOrder[0]).toBeLessThan(
            on.onEvent.mock.invocationCallOrder[0]!
        );
    });

    it("ends when the caller aborts", async () => {
        openStream();
        const caller = new AbortController();
        const on = callbacks();
        on.onOpen.mockImplementation(() => {
            caller.abort();
            return Promise.resolve();
        });
        await expect(client.listenToEvents("/events", caller.signal, on)).resolves.toBeUndefined();
    });

    it("gives up a connection that stays silent longer than the server's pings", async () => {
        jest.useFakeTimers();
        const body = openStream();
        const ended = jest.fn();
        void client
            .listenToEvents("/events", new AbortController().signal, callbacks())
            .then(ended);
        await jest.advanceTimersByTimeAsync(50_000);
        body.enqueue(new TextEncoder().encode("event: ping\ndata: \n\n"));
        await jest.advanceTimersByTimeAsync(50_000);
        expect(ended).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(10_000);
        expect(ended).toHaveBeenCalled();
    });

    it("refreshes an expired access token, and rejects when the stream cannot be opened", async () => {
        mockStreamingFetch.mockResolvedValue({ status: 401, text: () => Promise.resolve("") });
        fetchMock.mockResolvedValueOnce(json(200, { accessToken: "a2", refreshToken: "r2" }));
        const on = callbacks();
        await expect(
            client.listenToEvents("/events", new AbortController().signal, on)
        ).rejects.toMatchObject({ status: 401 });
        expect(mockStreamingFetch.mock.lastCall?.[1]).toMatchObject({
            headers: { Authorization: "Bearer a2" },
        });
        expect(on.onOpen).not.toHaveBeenCalled();

        mockStreamingFetch.mockRejectedValue(new Error("offline"));
        await expect(
            client.listenToEvents("/events", new AbortController().signal, on)
        ).rejects.toBeInstanceOf(client.NetworkError);
    });
});

describe("endpoints", () => {
    it("encodes ids taken from stored server data before putting them into URLs", async () => {
        const { analysisApi } = jest.requireActual<Endpoints>("../../src/api/endpoints");
        await client.saveTokens({ accessToken: "a1", refreshToken: "r1" });
        fetchMock.mockResolvedValue(json(200, []));
        await analysisApi.jobs(["a&b", "c"]);
        await analysisApi.retry("../../users/me").catch(() => undefined);
        expect(fetchMock.mock.calls[0]?.[0]).toBe("https://api.test/analysis/jobs?ids=a%26b,c");
        expect(fetchMock.mock.calls[1]?.[0]).toBe(
            "https://api.test/analysis/jobs/..%2F..%2Fusers%2Fme/retry"
        );
    });

    it("accepts cached analysis results written before newer fields existed", async () => {
        const { analysisApi } = jest.requireActual<Endpoints>("../../src/api/endpoints");
        await client.saveTokens({ accessToken: "a1", refreshToken: "r1" });
        const oldJob = {
            id: "j1",
            trackId: "t1",
            status: "done",
            error: null,
            fromCache: true,
            fingerprint: "shz:1",
            modelVersion: "v1",
            result: { fingerprint: "shz:1", model_version: "v1", genre: "rock" },
        };
        fetchMock.mockResolvedValue(json(200, [oldJob]));
        const [job] = await analysisApi.jobs(["j1"]);
        expect(job?.result).toMatchObject({
            genre: "rock",
            synced_lyrics: null,
            themes: [],
            tags: [],
        });
    });
});
