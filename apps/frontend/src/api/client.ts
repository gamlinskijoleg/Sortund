import * as SecureStore from "expo-secure-store";
import { fetch as streamingFetch } from "expo/fetch";
import { File, UploadType } from "expo-file-system";
import { z } from "zod";

import { isRecord } from "../utils/guards";
import { createSseParser, type ServerEvent } from "../utils/sse";
import { deviceHeaders } from "./device";

const ACCESS_KEY = "sortund.accessToken";
const REFRESH_KEY = "sortund.refreshToken";

/** A request that has not finished by then counts as "server unreachable" instead of hanging. */
const REQUEST_TIMEOUT_MS = 30_000;
/** Fragments are up to 12 MB; this leaves room for a slow mobile uplink. */
const UPLOAD_TIMEOUT_MS = 5 * 60_000;
/** The server pings every 25 s: an event stream silent for longer has lost its connection. */
const STREAM_SILENCE_MS = 60_000;

export class ApiError extends Error {
    constructor(
        message: string,
        readonly status: number,
        readonly body: unknown
    ) {
        super(message);
    }

    get code(): string | undefined {
        return isRecord(this.body) && typeof this.body.code === "string"
            ? this.body.code
            : undefined;
    }
}

/** The server answered with a success status, but the body does not have the expected shape. */
export class InvalidResponseError extends ApiError {
    constructor(path: string, status: number, body: unknown, issues: string) {
        super(`Unexpected response from ${path}: ${issues}`, status, body);
    }
}

/** Server is unreachable (no network, wrong URL, server down, no answer in time). */
export class NetworkError extends Error {}

export function apiBaseUrl(): string {
    const url = process.env.EXPO_PUBLIC_API_URL;
    if (!url) throw new NetworkError("EXPO_PUBLIC_API_URL is not set");
    return url.replace(/\/$/, "");
}

export const tokenPairSchema = z.object({ accessToken: z.string(), refreshToken: z.string() });
export type TokenPair = z.infer<typeof tokenPairSchema>;

let accessToken: string | null = null;
let refreshToken: string | null = null;
let tokensLoaded = false;
let loadingTokens: Promise<void> | null = null;
let onSessionExpired: (() => void) | null = null;

export function setSessionExpiredHandler(handler: () => void) {
    onSessionExpired = handler;
}

async function readStoredTokens() {
    try {
        const [access, refresh] = await Promise.all([
            SecureStore.getItemAsync(ACCESS_KEY),
            SecureStore.getItemAsync(REFRESH_KEY),
        ]);
        // Tokens saved meanwhile (sign-in during start-up) are newer than the stored ones.
        if (!tokensLoaded) {
            accessToken = access;
            refreshToken = refresh;
            tokensLoaded = true;
        }
    } finally {
        loadingTokens = null;
    }
}

export async function loadTokens(): Promise<boolean> {
    if (!tokensLoaded) {
        loadingTokens ??= readStoredTokens();
        await loadingTokens;
    }
    return !!refreshToken;
}

export async function saveTokens(pair: TokenPair | null) {
    accessToken = pair?.accessToken ?? null;
    refreshToken = pair?.refreshToken ?? null;
    tokensLoaded = true;
    await Promise.all(
        pair
            ? [
                  SecureStore.setItemAsync(ACCESS_KEY, pair.accessToken),
                  SecureStore.setItemAsync(REFRESH_KEY, pair.refreshToken),
              ]
            : [SecureStore.deleteItemAsync(ACCESS_KEY), SecureStore.deleteItemAsync(REFRESH_KEY)]
    );
}

export function hasSession(): boolean {
    return !!refreshToken;
}

/** Current access token in memory, if any (e.g. for best-effort server logout after clearing local state). */
export function getAccessToken(): string | null {
    return accessToken;
}

/** Runs `send` with an abort signal that fires after `timeoutMs`; failures become NetworkError. */
async function withTimeout<T>(
    timeoutMs: number,
    send: (signal: AbortSignal) => Promise<T>
): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await send(controller.signal);
    } catch (error) {
        if (error instanceof NetworkError) throw error;
        throw new NetworkError(controller.signal.aborted ? "No answer in time" : String(error));
    } finally {
        clearTimeout(timer);
    }
}

function parseBody(text: string): unknown {
    if (!text) return null;
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
}

type HttpResult = { status: number; body: unknown };

/** One HTTP request; the timeout also covers reading the response body. */
function request(path: string, init: RequestInit, timeoutMs: number): Promise<HttpResult> {
    return withTimeout(timeoutMs, async (signal) => {
        const res = await fetch(`${apiBaseUrl()}${path}`, { ...init, signal });
        return { status: res.status, body: parseBody(await res.text()) };
    });
}

const isOk = (status: number) => status >= 200 && status < 300;

function errorMessage(body: unknown, status: number): string {
    const message = isRecord(body) ? body.message : undefined;
    if (Array.isArray(message)) return message.join(", ");
    if (typeof message === "string") return message;
    return `HTTP ${status}`;
}

function toApiError(res: HttpResult): ApiError {
    return new ApiError(errorMessage(res.body, res.status), res.status, res.body);
}

let refreshing: Promise<boolean> | null = null;

/**
 * Exchanges the refresh token for a new pair. Concurrent callers share one request,
 * because the refresh token is single-use on the server. Resolves false when there is no session
 * (or the server rejected it, which ends the session); a server error rejects with ApiError.
 */
export function refreshTokens(): Promise<boolean> {
    if (!refreshToken) return Promise.resolve(false);
    refreshing ??= (async () => {
        const used = refreshToken;
        try {
            const res = await request(
                "/auth/refresh",
                {
                    method: "POST",
                    headers: { ...deviceHeaders(), Authorization: `Bearer ${used}` },
                },
                REQUEST_TIMEOUT_MS
            );
            // Signed out or in as someone else while the request was on the way: keep that state.
            if (refreshToken !== used) return !!refreshToken;
            const pair = tokenPairSchema.safeParse(res.body);
            if (isOk(res.status) && pair.success) {
                await saveTokens(pair.data);
                return true;
            }
            if (res.status === 401 || res.status === 403) {
                await saveTokens(null);
                onSessionExpired?.();
                return false;
            }
            throw toApiError(res);
        } finally {
            refreshing = null;
        }
    })();
    return refreshing;
}

/**
 * Sends the request with `token`; on 401 refreshes the tokens once and repeats it with the new
 * access token (unless another request already refreshed them meanwhile).
 */
async function withAuthRetry<T extends HttpResult>(
    auth: boolean,
    send: (token: string | null) => Promise<T>
): Promise<T> {
    await loadTokens();
    const token = auth ? accessToken : null;
    const res = await send(token);
    if (res.status !== 401 || !auth || !refreshToken) return res;
    if (accessToken !== token || (await refreshTokens())) return send(accessToken);
    return res;
}

/** The successful response body, checked against `schema`. */
function parseResponse<S extends z.ZodType>(path: string, schema: S, res: HttpResult): z.output<S> {
    if (!isOk(res.status)) throw toApiError(res);
    const parsed = schema.safeParse(res.body);
    if (!parsed.success) {
        throw new InvalidResponseError(path, res.status, res.body, z.prettifyError(parsed.error));
    }
    return parsed.data;
}

export async function api<S extends z.ZodType>(
    path: string,
    schema: S,
    options: {
        method?: string;
        body?: unknown;
        auth?: boolean;
        /** Explicit bearer token (used with `auth: false` to avoid token refresh). */
        token?: string;
        timeoutMs?: number;
    } = {}
): Promise<z.output<S>> {
    const {
        method = "GET",
        body,
        auth = true,
        token: explicitToken,
        timeoutMs = REQUEST_TIMEOUT_MS,
    } = options;
    const res = await withAuthRetry(auth, (token) => {
        // The device headers name this session in the device list (login, register, refresh).
        const headers: Record<string, string> = {
            ...deviceHeaders(),
            Accept: "application/json",
        };
        if (body !== undefined) headers["Content-Type"] = "application/json";
        const bearer = explicitToken ?? token;
        if (bearer) headers.Authorization = `Bearer ${bearer}`;
        const payload = body === undefined ? undefined : JSON.stringify(body);
        return request(path, { method, headers, body: payload }, timeoutMs);
    });
    return parseResponse(path, schema, res);
}

/**
 * Listens to a server-sent event stream until the server ends it, the connection is lost or `signal`
 * aborts. `onOpen` runs once the server has subscribed this client, so nothing that changes after it
 * is missed. Rejects when the stream cannot be opened or a callback fails.
 */
export async function listenToEvents(
    path: string,
    signal: AbortSignal,
    { onOpen, onEvent }: { onOpen: () => Promise<void>; onEvent: (event: ServerEvent) => void }
): Promise<void> {
    const connection = new AbortController();
    const disconnect = () => connection.abort();
    signal.addEventListener("abort", disconnect);
    let silence = setTimeout(disconnect, STREAM_SILENCE_MS);
    try {
        const opened = await withAuthRetry(true, async (token) => {
            const headers: Record<string, string> = { Accept: "text/event-stream" };
            if (token) headers.Authorization = `Bearer ${token}`;
            try {
                const response = await streamingFetch(`${apiBaseUrl()}${path}`, {
                    headers,
                    signal: connection.signal,
                });
                const body = isOk(response.status) ? null : parseBody(await response.text());
                return { status: response.status, body, stream: response.body };
            } catch (error) {
                throw new NetworkError(String(error));
            }
        });
        if (!isOk(opened.status) || !opened.stream) throw toApiError(opened);
        await onOpen();

        const reader = opened.stream.getReader();
        const decoder = new TextDecoder();
        const parse = createSseParser();
        for (;;) {
            // A lost connection ends the stream like the server's own end: the caller opens a new one.
            const chunk = await reader.read().catch(() => null);
            if (!chunk || chunk.done) return;
            clearTimeout(silence);
            silence = setTimeout(disconnect, STREAM_SILENCE_MS);
            for (const event of parse(decoder.decode(chunk.value, { stream: true })))
                onEvent(event);
        }
    } finally {
        clearTimeout(silence);
        signal.removeEventListener("abort", disconnect);
        disconnect();
    }
}

/** Multipart upload of a local file with extra form fields (used for analysis fragments). */
export async function uploadFile<S extends z.ZodType>(
    path: string,
    schema: S,
    fileUri: string,
    fields: Record<string, string>
): Promise<z.output<S>> {
    const file = new File(fileUri);
    const res = await withAuthRetry(true, (token) =>
        withTimeout(UPLOAD_TIMEOUT_MS, async (signal) => {
            const result = await file.upload(`${apiBaseUrl()}${path}`, {
                httpMethod: "POST",
                uploadType: UploadType.MULTIPART,
                fieldName: "file",
                parameters: fields,
                headers: token ? { Authorization: `Bearer ${token}` } : {},
                signal,
            });
            return { status: result.status, body: parseBody(result.body) };
        })
    );
    return parseResponse(path, schema, res);
}
