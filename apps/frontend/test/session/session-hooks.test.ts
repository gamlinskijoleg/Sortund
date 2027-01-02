/** Account-bound background work is started on sign-in and stopped on sign-out. */
jest.mock("@/utils/logger", () => ({
    log: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock("../../src/analysis/manager", () => ({
    followJobs: jest.fn(),
    stopFollowingJobs: jest.fn(),
    useAnalysisStore: { getState: () => ({ refreshUsage: jest.fn(() => Promise.resolve()) }) },
}));
jest.mock("../../src/notifications/push", () => ({
    registerForPushNotifications: jest.fn(() => Promise.resolve()),
}));
jest.mock("../../src/sync/sync", () => ({
    syncNow: jest.fn(() => Promise.resolve()),
    resetSyncState: jest.fn(),
    hasPendingSyncData: jest.fn(() => false),
}));
jest.mock("../../src/api/client", () => ({ hasSession: jest.fn(() => true) }));
jest.mock("../../src/library/name-lookup-runner", () => ({
    runNameLookups: jest.fn(() => Promise.resolve()),
}));
jest.mock("../../src/data/music", () => {
    const listeners: (() => void)[] = [];
    return {
        __scanned: listeners,
        onLibraryScanned: (l: () => void) => listeners.push(l),
    };
});
jest.mock("../../src/store/useAuthStore", () => {
    const hooks: { in: (() => void)[]; out: (() => void)[] } = { in: [], out: [] };
    return {
        __hooks: hooks,
        onSignedIn: (h: () => void) => hooks.in.push(h),
        onSignedOut: (h: () => void) => hooks.out.push(h),
        useAuthStore: { getState: () => ({ user: { id: "user-1" } }) },
    };
});
jest.mock("../../src/sync/library-owner", () => ({ syncAfterSignIn: jest.fn() }));

const { __hooks } = jest.requireMock<{
    __hooks: { in: (() => void)[]; out: (() => void)[] };
}>("../../src/store/useAuthStore");
const manager = jest.requireMock<{
    followJobs: jest.Mock;
    stopFollowingJobs: jest.Mock;
}>("../../src/analysis/manager");
const sync = jest.requireMock<{
    syncNow: jest.Mock;
    resetSyncState: jest.Mock;
    hasPendingSyncData: jest.Mock;
}>("../../src/sync/sync");
const client = jest.requireMock<{ hasSession: jest.Mock }>("../../src/api/client");
const owner = jest.requireMock<{ syncAfterSignIn: jest.Mock }>("../../src/sync/library-owner");
const { __scanned } = jest.requireMock<{ __scanned: (() => void)[] }>("../../src/data/music");
const push = jest.requireMock<{
    registerForPushNotifications: jest.Mock;
}>("../../src/notifications/push");
const { registerSessionHooks } = jest.requireActual<
    typeof import("../../src/session/session-hooks")
>("../../src/session/session-hooks");

describe("registerSessionHooks", () => {
    it("registers once", () => {
        registerSessionHooks();
        registerSessionHooks();
        expect(__hooks.in).toHaveLength(1);
        expect(__hooks.out).toHaveLength(1);
    });

    it("starts push, the job stream and the first sync of the signed-in account", () => {
        __hooks.in.forEach((h) => h());
        // No permission prompt right after sign-in (it is asked when an analysis starts).
        expect(push.registerForPushNotifications).toHaveBeenCalledWith({ askPermission: false });
        expect(manager.followJobs).toHaveBeenCalled();
        expect(owner.syncAfterSignIn).toHaveBeenCalledWith("user-1");
    });

    it("closes the job stream and resets the sync state on sign-out", () => {
        __hooks.out.forEach((h) => h());
        expect(manager.stopFollowingJobs).toHaveBeenCalled();
        expect(sync.resetSyncState).toHaveBeenCalled();
    });

    it("syncs after a library scan only when remote data is waiting for local tracks", () => {
        sync.syncNow.mockClear();
        __scanned.forEach((l) => l());
        expect(sync.syncNow).not.toHaveBeenCalled();

        sync.hasPendingSyncData.mockReturnValue(true);
        __scanned.forEach((l) => l());
        expect(sync.syncNow).toHaveBeenCalledTimes(1);

        client.hasSession.mockReturnValue(false);
        __scanned.forEach((l) => l());
        expect(sync.syncNow).toHaveBeenCalledTimes(1);
    });
});
