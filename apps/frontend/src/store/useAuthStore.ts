import { create } from "zustand";
import {
    ApiError,
    NetworkError,
    getAccessToken,
    hasSession,
    loadTokens,
    saveTokens,
    setSessionExpiredHandler,
    type TokenPair,
} from "../api/client";
import { authApi, type UserProfile } from "../api/endpoints";
import { createPoller } from "@/utils/poller";
import { log } from "@/utils/logger";

export type AuthErrorCode =
    | "invalidCredentials"
    | "emailTaken"
    | "blocked"
    | "network"
    | "weakPassword"
    | "invalidEmail"
    | "tooManyAttempts"
    | "server"
    | "unknown";

interface AuthState {
    user: UserProfile | null;
    status: "unknown" | "signedOut" | "signedIn";
    restore: () => Promise<void>;
    login: (email: string, password: string) => Promise<AuthErrorCode | null>;
    register: (email: string, password: string) => Promise<AuthErrorCode | null>;
    /** Signs out on this device; works offline too (the server session then simply expires). */
    logout: () => Promise<void>;
}

export function toErrorCode(error: unknown): AuthErrorCode {
    if (error instanceof NetworkError) return "network";
    if (error instanceof ApiError) {
        if (error.status === 401) return "invalidCredentials";
        if (error.status === 403) return "blocked";
        if (error.status === 409) return "emailTaken";
        // Per-IP rate limit or a temporarily locked account after repeated wrong passwords.
        if (error.status === 429) return "tooManyAttempts";
        if (error.status === 400)
            return error.message.includes("email") ? "invalidEmail" : "weakPassword";
        if (error.status >= 500) return "server";
    }
    return "unknown";
}

/** The server no longer accepts this session (expired, revoked, account blocked). */
const isSessionRejected = (error: unknown) =>
    error instanceof ApiError && (error.status === 401 || error.status === 403);

let afterLoginHooks: (() => void)[] = [];
let afterLogoutHooks: (() => void)[] = [];

/** Callbacks run after sign-in / session restore (push registration, sync, resume polling). */
export function onSignedIn(hook: () => void) {
    afterLoginHooks.push(hook);
    return () => {
        afterLoginHooks = afterLoginHooks.filter((h) => h !== hook);
    };
}

/** Callbacks run after logout or session expiry (stop polling, reset the sync state). */
export function onSignedOut(hook: () => void) {
    afterLogoutHooks.push(hook);
    return () => {
        afterLogoutHooks = afterLogoutHooks.filter((h) => h !== hook);
    };
}

function runHooks(hooks: (() => void)[], label: string) {
    hooks.forEach((hook) => {
        try {
            hook();
        } catch (error) {
            log.warn(`${label} hook failed`, error);
        }
    });
}

/** How often an offline start retries reaching the server while the app stays open. */
const SIGN_IN_RETRY_MS = 60_000;

const normalizeEmail = (email: string) => email.trim().toLowerCase();

export const useAuthStore = create<AuthState>((set, get) => {
    /**
     * Incremented whenever the session is replaced or ended, so a profile request that answers
     * afterwards (a retry, a slow restore) cannot sign the previous session back in.
     */
    let sessionGeneration = 0;

    const signedOut = () => {
        sessionGeneration++;
        signInRetry.stop();
        if (get().status === "signedOut") return;
        set({ user: null, status: "signedOut" });
        runHooks(afterLogoutHooks, "After-logout");
    };

    const finishSignIn = async () => {
        const generation = sessionGeneration;
        const user = await authApi.me();
        if (generation !== sessionGeneration) return;
        signInRetry.stop();
        set({ user, status: "signedIn" });
        runHooks(afterLoginHooks, "After-login");
    };

    // An offline start (or a server error) keeps the stored session; sign-in is finished later.
    const signInRetry = createPoller({
        intervalMs: SIGN_IN_RETRY_MS,
        maxBackoffMs: SIGN_IN_RETRY_MS,
        firstDelayMs: SIGN_IN_RETRY_MS,
        resumeDelayMs: 0,
        tick: async () => {
            try {
                await finishSignIn();
            } catch (error) {
                if (!isSessionRejected(error)) throw error;
                await saveTokens(null);
                signedOut();
            }
            return "done";
        },
    });

    setSessionExpiredHandler(signedOut);

    const signIn = async (obtainTokens: () => Promise<TokenPair>) => {
        sessionGeneration++;
        try {
            await saveTokens(await obtainTokens());
        } catch (error) {
            return toErrorCode(error);
        }
        try {
            await finishSignIn();
            return null;
        } catch (error) {
            // Without the profile the sign-in is not finished: drop the new tokens instead of
            // leaving a session the UI does not show.
            await saveTokens(null);
            return toErrorCode(error);
        }
    };

    return {
        user: null,
        status: "unknown",

        restore: async () => {
            try {
                if (!(await loadTokens())) {
                    set({ status: "signedOut" });
                    return;
                }
                await finishSignIn();
            } catch (error) {
                if (isSessionRejected(error)) {
                    await saveTokens(null);
                    signedOut();
                } else if (!hasSession()) {
                    // e.g. the secure storage could not be read
                    log.warn("Session restore failed", error);
                    set({ user: null, status: "signedOut" });
                } else {
                    // Offline start or a server error: keep the session, the app works locally,
                    // and finish signing in (hooks: push, polling, sync) once the server answers.
                    if (!(error instanceof NetworkError)) log.warn("Session restore failed", error);
                    set({ status: "signedIn" });
                    signInRetry.start();
                }
            }
        },

        login: (email, password) => signIn(() => authApi.login(normalizeEmail(email), password)),

        // Registration signs the user in immediately.
        register: (email, password) =>
            signIn(() => authApi.register(normalizeEmail(email), password)),

        logout: async () => {
            // Capture the old token and sign out locally right away so offline / slow networks
            // never block logout or race with a subsequent sign-in.
            const oldToken = getAccessToken();
            await saveTokens(null);
            signedOut();
            if (!oldToken) return;
            void Promise.allSettled([
                authApi.setPushToken(null, oldToken),
                authApi.logout(oldToken),
            ]).then(([, ended]) => {
                if (ended.status === "rejected") log.warn("Logout request failed", ended.reason);
            });
        },
    };
});

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Client-side check mirroring the server rules. */
export function validateCredentials(email: string, password: string): AuthErrorCode | null {
    if (!EMAIL_RE.test(email.trim())) return "invalidEmail";
    if (
        password.length < 8 ||
        password.length > 72 ||
        !/\p{L}/u.test(password) ||
        !/\d/.test(password)
    ) {
        return "weakPassword";
    }
    return null;
}
