import { getPermissionsAsync } from "expo-media-library";
import { useEffect } from "react";
import { AppState, Linking, View } from "react-native";

import { startLibrarySync } from "../../data/music";
import { useT } from "../../i18n";
import { useScanStore } from "../../store/useScanStore";
import { log } from "@/utils/logger";
import { AppButton, EmptyState, Notice } from "../ui/primitives";

function openAppSettings() {
    Linking.openSettings().catch((error: unknown) =>
        log.warn("Could not open the app settings", error)
    );
}

/** Asks for access again (Android shows its dialog while it still may) or opens the app settings. */
function grantAccess(canAskAgain: boolean) {
    if (canAskAgain) void startLibrarySync(true);
    else openAppSettings();
}

/**
 * Access granted in the system settings while the app was in the background is picked up when the
 * user comes back. Only checks, never asks: the request is the button's job.
 */
export function useRecheckAccessOnResume() {
    const denied = useScanStore((s) => s.status?.kind === "denied");
    useEffect(() => {
        if (!denied) return undefined;
        const subscription = AppState.addEventListener("change", (state) => {
            if (state !== "active") return;
            getPermissionsAsync(false, ["audio"])
                .then((permission) => {
                    if (permission.granted) void startLibrarySync(true);
                })
                .catch((error: unknown) => log.warn("Could not check the audio permission", error));
        });
        return () => subscription.remove();
    }, [denied]);
}

/** Banner above an old (cached) list that cannot be played because access was taken away. */
export function LibraryAccessBanner() {
    const t = useT();
    const status = useScanStore((s) => s.status);
    if (status?.kind !== "denied") return null;
    return (
        <View style={{ gap: 8 }}>
            <Notice tone="warning" text={t("home.accessLost")} />
            <AppButton
                compact
                variant="secondary"
                icon="folder-music-outline"
                label={status.canAskAgain ? t("home.allowAccess") : t("home.openSettings")}
                onPress={() => grantAccess(status.canAskAgain)}
            />
        </View>
    );
}

/** Empty library: no access, or nothing found in the Music folder. */
export function LibraryEmptyState() {
    const t = useT();
    const status = useScanStore((s) => s.status);
    if (status?.kind === "denied") {
        return (
            <EmptyState
                icon="folder-lock-outline"
                text={t("home.accessDenied")}
                action={
                    <AppButton
                        compact
                        icon="folder-music-outline"
                        label={status.canAskAgain ? t("home.allowAccess") : t("home.openSettings")}
                        onPress={() => grantAccess(status.canAskAgain)}
                    />
                }
            />
        );
    }
    return (
        <EmptyState
            icon="music-off"
            text={t("home.empty")}
            action={
                <AppButton
                    compact
                    variant="secondary"
                    icon="refresh"
                    label={t("home.scanAgain")}
                    onPress={() => void startLibrarySync(true)}
                />
            }
        />
    );
}
