import { startPolling, stopPolling, useAnalysisStore } from "../analysis/manager";
import { hasSession } from "../api/client";
import { onLibraryScanned } from "../data/music";
import { runNameLookups } from "../library/name-lookup-runner";
import { registerForPushNotifications } from "../notifications/push";
import { onSignedIn, onSignedOut } from "../store/useAuthStore";
import { hasPendingSyncData, resetSyncState, syncNow } from "../sync/sync";
import { log } from "@/utils/logger";

let registered = false;

/** Starts / stops account-bound background work when the user signs in or out. Idempotent. */
export function registerSessionHooks() {
    if (registered) return;
    registered = true;
    onSignedIn(() => {
        // Only when already allowed: the permission is asked when the user starts an analysis.
        void registerForPushNotifications({ askPermission: false });
        startPolling();
        void useAnalysisStore.getState().refreshUsage();
        syncNow().catch((error: unknown) => log.warn("Initial sync failed", error));
        void runNameLookups();
    });
    onSignedOut(() => {
        stopPolling();
        resetSyncState();
    });
    // Remote data for tracks the last sync could not match is applied once new tracks are scanned.
    onLibraryScanned(() => {
        // Messy file names found by the scan are checked online in the background.
        void runNameLookups();
        if (!hasSession() || !hasPendingSyncData()) return;
        syncNow().catch((error: unknown) => log.warn("Sync after library scan failed", error));
    });
}
