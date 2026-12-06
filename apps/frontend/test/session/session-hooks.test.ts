/** Account-bound background work is started on sign-in and stopped on sign-out. */
jest.mock("@/utils/logger", () => ({
    log: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock("../../src/analysis/manager", () => ({
    startPolling: jest.fn(),
    stopPolling: jest.fn(),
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
    const hooks = { in: [] as (() => void)[], out: [] as (() => void)[] };
    return {
        __hooks: hooks,
        onSignedIn: (h: () => void) => hooks.in.push(h),
        onSignedOut: (h: () => void) => hooks.out.push(h),
    };
});

/* eslint-disable @typescript-eslint/no-require-imports */
const { __hooks } = require("../../src/store/useAuthStore") as {
    __hooks: { in: (() => void)[]; out: (() => void)[] };
};
const manager = require("../../src/analysis/manager") as {
    startPolling: jest.Mock;
    stopPolling: jest.Mock;
};
const sync = require("../../src/sync/sync") as {
    syncNow: jest.Mock;
    resetSyncState: jest.Mock;
    hasPendingSyncData: jest.Mock;
};
const client = require("../../src/api/client") as { hasSession: jest.Mock };
const { __scanned } = require("../../src/data/music") as { __scanned: (() => void)[] };
const push = require("../../src/notifications/push") as {
    registerForPushNotifications: jest.Mock;
};
const { registerSessionHooks } =
    require("../../src/session/session-hooks") as typeof import("../../src/session/session-hooks");
/* eslint-enable @typescript-eslint/no-require-imports */

describe("registerSessionHooks", () => {
    it("registers once", () => {
        registerSessionHooks();
        registerSessionHooks();
        expect(__hooks.in).toHaveLength(1);
        expect(__hooks.out).toHaveLength(1);
    });

    it("starts push, polling and sync on sign-in", () => {
        __hooks.in.forEach((h) => h());
        // No permission prompt right after sign-in (it is asked when an analysis starts).
        expect(push.registerForPushNotifications).toHaveBeenCalledWith({ askPermission: false });
        expect(manager.startPolling).toHaveBeenCalled();
        expect(sync.syncNow).toHaveBeenCalled();
    });

    it("stops polling and resets the sync state on sign-out", () => {
        __hooks.out.forEach((h) => h());
        expect(manager.stopPolling).toHaveBeenCalled();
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
