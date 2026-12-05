import * as SecureStore from "expo-secure-store";
import { File, UploadType } from "expo-file-system";

const ACCESS_KEY = "sortund.accessToken";
const REFRESH_KEY = "sortund.refreshToken";

/** A request that has not finished by then counts as "server unreachable" instead of hanging. */
const REQUEST_TIMEOUT_MS = 30_000;
/** Fragments are up to 12 MB; this leaves room for a slow mobile uplink. */
const UPLOAD_TIMEOUT_MS = 5 * 60_000;

export class ApiError extends Error {
    constructor(
        message: string,
        readonly status: number,
        readonly body: unknown
    ) {
        super(message);
    }

    get code(): string | undefined {
        const b = this.body as { code?: unknown } | null;
        return typeof b?.code === "string" ? b.code : undefined;
    }
}

/** Server is unreachable (no network, wrong URL, server down, no answer in time). */
export class NetworkError extends Error {}

export function apiBaseUrl(): string {
    const url = process.env.EXPO_PUBLIC_API_URL;
    if (!url) throw new NetworkError("EXPO_PUBLIC_API_URL is not set");
    return url.replace(/\/$/, "");
}

export type TokenPair = { accessToken: string; refreshToken: string };

function isTokenPair(value: unknown): value is TokenPair {
    const v = value as Partial<TokenPair> | null;
    return typeof v?.accessToken === "string" && typeof v.refreshToken === "string";
}

let accessToken: string | null = null;
let refreshToken: string | null = null;
let tokensLoaded = false;
let loadingTokens: Promise<void> | null = null;
let onSessionExpired: (() => void) | null = null;

export function setSessionExpiredHandler(handler: () => void) {
    onSessionExpired = handler;
}

export async function loadTokens(): Promise<boolean> {
    if (!tokensLoaded) {
        loadingTokens ??= (async () => {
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
        })();
        await loadingTokens;
    }
    return !!refreshToken;
}

export async function saveTokens(pair: TokenPair | null) {
    accessToken = pair?.accessToken ?? null;
    refreshToken = pair?.refreshToken ?? null;
    tokensLoaded = true;
    if (pair) {
        await SecureStore.setItemAsync(ACCESS_KEY, pair.accessToken);
        await SecureStore.setItemAsync(REFRESH_KEY, pair.refreshToken);
    } else {
        await SecureStore.deleteItemAsync(ACCESS_KEY);
        await SecureStore.deleteItemAsync(REFRESH_KEY);
    }
}

export function hasSession(): boolean {
    return !!refreshToken;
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
        return JSON.parse(text) as unknown;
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
    const message = (body as { message?: unknown } | null)?.message;
    if (Array.isArray(message)) return message.join(", ");
    if (typeof message === "string") return message;
    return `HTTP ${status}`;
}

function toApiError(res: HttpResult): ApiError {
    return new ApiError(errorMessage(res.body, res.status), res.status, res.body);
}

let refreshing: Promise<boolean> | null = null;

/**
 * Exchanges the refresh token for a new pair (REQ 7). Concurrent callers share one request,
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
                { method: "POST", headers: { Authorization: `Bearer ${used}` } },
                REQUEST_TIMEOUT_MS
            );
            // Signed out or in as someone else while the request was on the way: keep that state.
            if (refreshToken !== used) return !!refreshToken;
            if (isOk(res.status) && isTokenPair(res.body)) {
                await saveTokens(res.body);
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

export async function api<T>(
    path: string,
    options: { method?: string; body?: unknown; auth?: boolean; timeoutMs?: number } = {}
): Promise<T> {
    const { method = "GET", body, auth = true, timeoutMs = REQUEST_TIMEOUT_MS } = options;
    const res = await withAuthRetry(auth, (token) => {
        const headers: Record<string, string> = { Accept: "application/json" };
        if (body !== undefined) headers["Content-Type"] = "application/json";
        if (token) headers.Authorization = `Bearer ${token}`;
        const payload = body === undefined ? undefined : JSON.stringify(body);
        return request(path, { method, headers, body: payload }, timeoutMs);
    });
    if (!isOk(res.status)) throw toApiError(res);
    return res.body as T;
}

/** Multipart upload of a local file with extra form fields (used for analysis fragments). */
export async function uploadFile<T>(
    path: string,
    fileUri: string,
    fields: Record<string, string>
): Promise<T> {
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
    if (!isOk(res.status)) throw toApiError(res);
    return res.body as T;
}
