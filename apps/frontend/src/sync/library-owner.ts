import { clearAccountData, kvGet, kvSet } from "../data/db";
import { refreshLibrary } from "../data/music";
import { showDialog } from "../feedback/feedback-store";
import { t } from "../i18n";
import { useAuthStore } from "../store/useAuthStore";
import { usePlaylistStore } from "../store/usePlaylistStore";
import { log } from "@/utils/logger";
import { syncNow } from "./sync";

/** Id of the account whose favourites, tags, edits and playlists this device holds. */
const OWNER_KEY = "sync.accountId";

/** Takes the device's data into `userId`'s account, after clearing it first when `clean`. */
function adopt(userId: string, clean: boolean) {
    // Signed out or in as someone else while the question was on screen.
    if (useAuthStore.getState().user?.id !== userId) return;
    if (clean) {
        clearAccountData();
        refreshLibrary();
        usePlaylistStore.getState().load();
    }
    kvSet(OWNER_KEY, userId);
    syncNow().catch((error: unknown) => log.warn("Sync after sign-in failed", error));
}

/**
 * First sync after a sign-in. Data on the device goes into the account without asking when it
 * is this account's or nobody's (used without an account); when another account left it here,
 * the user decides, so one person's playlists never end up in someone else's account unasked.
 */
export function syncAfterSignIn(userId: string) {
    const owner = kvGet(OWNER_KEY);
    if (owner === null || owner === userId) {
        adopt(userId, false);
        return;
    }
    showDialog({
        title: t("sync.otherAccount.title"),
        message: t("sync.otherAccount.message"),
        buttons: [
            { label: t("sync.otherAccount.clean"), onPress: () => adopt(userId, true) },
            { label: t("sync.otherAccount.keep"), onPress: () => adopt(userId, false) },
        ],
    });
}
