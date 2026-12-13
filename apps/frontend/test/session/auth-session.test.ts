/**
 * Session lifecycle of useAuthStore: what happens on logout, on session expiry and on an
 * offline / server-error start.
 */
import { AppState, type AppStateStatus } from "react-native";

jest.mock("@/utils/logger", () => ({
    log: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock("expo-secure-store", () => ({
    getItemAsync: jest.fn(() => Promise.resolve(null)),
    setItemAsync: jest.fn(() => Promise.resolve()),
    deleteItemAsync: jest.fn(() => Promise.resolve()),
}));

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
    const state: { handler: (() => void) | null; tokens: boolean } = {
        handler: null,
        tokens: true,
    };
    return {
        ApiError,
        NetworkError,
        __state: state,
        loadTokens: jest.fn(() => Promise.resolve(state.tokens)),
        saveTokens: jest.fn((pair: unknown) => {
            state.tokens = !!pair;
            return Promise.resolve();
        }),
        hasSession: jest.fn(() => state.tokens),
        getAccessToken: jest.fn(() => (state.tokens ? "tok" : null)),
        setSessionExpiredHandler: jest.fn((h: () => void) => {
            state.handler = h;
        }),
    };
});

jest.mock("../../src/api/endpoints", () => ({
    authApi: {
        me: jest.fn(),
        login: jest.fn(),
        register: jest.fn(),
        logout: jest.fn(() => Promise.resolve()),
        setPushToken: jest.fn(() => Promise.resolve()),
    },
}));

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
    __state: { handler: (() => void) | null; tokens: boolean };
    saveTokens: jest.Mock;
}>("../../src/api/client");
const { authApi } = jest.requireMock<{
    authApi: { me: jest.Mock; login: jest.Mock };
}>("../../src/api/endpoints");
const auth = jest.requireActual<typeof import("../../src/store/useAuthStore")>(
    "../../src/store/useAuthStore"
);

const user = { id: "u1", email: "a@b.cd" };

function setAppState(state: AppStateStatus) {
    for (const l of [...appStateListeners]) l(state);
}

describe("useAuthStore session lifecycle", () => {
    const signedIn = jest.fn();
    const signedOut = jest.fn();
    let unsubscribe: (() => void)[] = [];

    beforeEach(() => {
        jest.useFakeTimers();
        client.__state.tokens = true;
        auth.useAuthStore.setState({ user: null, status: "unknown" });
        unsubscribe = [auth.onSignedIn(signedIn), auth.onSignedOut(signedOut)];
    });

    afterEach(async () => {
        // Leave no pending retry behind for the next test.
        await auth.useAuthStore.getState().logout();
        unsubscribe.forEach((u) => u());
        jest.clearAllTimers();
        jest.useRealTimers();
    });

    it("runs sign-out hooks on logout", async () => {
        authApi.me.mockResolvedValueOnce(user);
        await auth.useAuthStore.getState().restore();
        expect(signedIn).toHaveBeenCalledTimes(1);

        await auth.useAuthStore.getState().logout();
        expect(signedOut).toHaveBeenCalledTimes(1);
        expect(auth.useAuthStore.getState().status).toBe("signedOut");
    });

    it("runs sign-out hooks when the session expires", async () => {
        authApi.me.mockResolvedValueOnce(user);
        await auth.useAuthStore.getState().restore();

        client.__state.tokens = false;
        client.__state.handler?.();
        expect(signedOut).toHaveBeenCalledTimes(1);
        expect(auth.useAuthStore.getState().status).toBe("signedOut");
    });

    it("finishes an offline start once the app returns to the foreground", async () => {
        authApi.me.mockRejectedValueOnce(new client.NetworkError("offline"));
        await auth.useAuthStore.getState().restore();
        expect(auth.useAuthStore.getState().status).toBe("signedIn");
        expect(signedIn).not.toHaveBeenCalled();

        authApi.me.mockResolvedValueOnce(user);
        setAppState("active");
        await jest.runOnlyPendingTimersAsync();
        expect(signedIn).toHaveBeenCalledTimes(1);
        expect(auth.useAuthStore.getState().user).toEqual(user);
    });

    it("retries an offline start periodically while the app stays open", async () => {
        authApi.me.mockRejectedValue(new client.NetworkError("offline"));
        await auth.useAuthStore.getState().restore();
        await jest.advanceTimersByTimeAsync(60_000);
        expect(signedIn).not.toHaveBeenCalled();

        authApi.me.mockResolvedValue(user);
        await jest.advanceTimersByTimeAsync(60_000);
        expect(signedIn).toHaveBeenCalledTimes(1);

        // Retries stop once signed in.
        const calls = authApi.me.mock.calls.length;
        await jest.advanceTimersByTimeAsync(300_000);
        setAppState("active");
        await jest.runOnlyPendingTimersAsync();
        expect(authApi.me.mock.calls.length).toBe(calls);
        authApi.me.mockReset();
    });

    it("keeps the session on a server error at startup", async () => {
        authApi.me.mockRejectedValueOnce(new client.ApiError("Bad gateway", 502));
        await auth.useAuthStore.getState().restore();
        expect(auth.useAuthStore.getState().status).toBe("signedIn");
        expect(client.saveTokens).not.toHaveBeenCalledWith(null);
    });

    it("signs out when the server rejects the session at startup", async () => {
        authApi.me.mockRejectedValueOnce(new client.ApiError("Unauthorized", 401));
        await auth.useAuthStore.getState().restore();
        expect(auth.useAuthStore.getState().status).toBe("signedOut");
    });

    it("does not sign back in when a retry answers after logout", async () => {
        authApi.me.mockRejectedValueOnce(new client.NetworkError("offline"));
        await auth.useAuthStore.getState().restore();

        let answer!: (u: typeof user) => void;
        authApi.me.mockReturnValueOnce(new Promise((r) => (answer = r)));
        setAppState("active");
        await jest.runOnlyPendingTimersAsync(); // retry request is on the way
        await auth.useAuthStore.getState().logout();
        answer(user);
        await jest.runOnlyPendingTimersAsync();

        expect(auth.useAuthStore.getState().status).toBe("signedOut");
        expect(signedIn).not.toHaveBeenCalled();
    });

    it("does not leave a half-finished sign-in when the profile cannot be loaded", async () => {
        client.__state.tokens = false;
        auth.useAuthStore.setState({ status: "signedOut" });
        authApi.login.mockResolvedValueOnce({ accessToken: "a", refreshToken: "r" });
        authApi.me.mockRejectedValueOnce(new client.NetworkError("offline"));

        const code = await auth.useAuthStore.getState().login("a@b.cd", "secret123");

        expect(code).toBe("network");
        expect(client.__state.tokens).toBe(false);
        expect(auth.useAuthStore.getState().status).toBe("signedOut");
        expect(signedIn).not.toHaveBeenCalled();
    });

    it("does not retry an offline start after logout", async () => {
        authApi.me.mockRejectedValueOnce(new client.NetworkError("offline"));
        await auth.useAuthStore.getState().restore();
        await auth.useAuthStore.getState().logout();

        authApi.me.mockResolvedValue(user);
        setAppState("active");
        await jest.advanceTimersByTimeAsync(120_000);
        expect(signedIn).not.toHaveBeenCalled();
        authApi.me.mockReset();
    });

    it("signs out locally right away without waiting for a slow server logout (3.20)", async () => {
        authApi.me.mockResolvedValueOnce(user);
        await auth.useAuthStore.getState().restore();

        const { authApi: mockedApi } = jest.requireMock<{
            authApi: { logout: jest.Mock; setPushToken: jest.Mock };
        }>("../../src/api/endpoints");
        // Never-resolving server calls simulate an offline / hanging network.
        mockedApi.logout.mockReturnValueOnce(new Promise(() => undefined));
        mockedApi.setPushToken.mockReturnValueOnce(new Promise(() => undefined));

        await auth.useAuthStore.getState().logout();
        expect(auth.useAuthStore.getState().status).toBe("signedOut");
        expect(client.__state.tokens).toBe(false);
        expect(signedOut).toHaveBeenCalledTimes(1);
    });
});
