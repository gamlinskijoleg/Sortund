import { Stack } from "expo-router";
import { setOptions } from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { Appearance, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { MusicBottomNav } from "../components/music/music-bottom-nav";
import { MiniPlayer } from "../components/music/mini-player";
import { PlayerSheet } from "../components/music/player-sheet";
import { initPlayer } from "../player/music-player";
import { initDatabase } from "../data/db";
import { onLibraryScanned, startLibrarySync } from "../data/music";
import { useSettingsStore } from "../store/useSettingsStore";
import { useAuthStore } from "../store/useAuthStore";
import { usePlaylistStore } from "../store/usePlaylistStore";
import { deleteUnusedCovers } from "../library/playlist-cover";
import { listenForAnalysisPushes } from "../notifications/push";
import { registerSessionHooks } from "../session/session-hooks";
import { UpdateSheet } from "../components/updates/update-sheet";
import { FeedbackHost } from "../components/ui/feedback-host";
import { useUpdateStore } from "../updates/updater";
import { useUiStore } from "../store/useUiStore";
import { useAppTheme, useResolvedScheme } from "../theme/app-theme";
import { cleanupCache } from "@/utils/file-utils";
import { log } from "@/utils/logger";

setOptions({ duration: 1000, fade: true });

// Settings must be known before the first render (language, theme).
try {
    initDatabase();
    useSettingsStore.getState().load();
} catch (error) {
    log.error("Database init failed", error);
}

registerSessionHooks();

export default function RootLayout() {
    const scheme = useResolvedScheme();
    const theme = useAppTheme();
    // While the full player covers the app, screen readers must not reach the screen below it.
    const playerExpanded = useUiStore((s) => s.playerExpanded);
    const themeMode = useSettingsStore((s) => s.themeMode);

    // Native screens (the cover crop screen, system dialogs) pick light or dark resources from the
    // native night mode, which follows the system unless the app's own choice is passed down.
    useEffect(() => {
        Appearance.setColorScheme(themeMode === "system" ? "unspecified" : themeMode);
    }, [themeMode]);

    useEffect(() => {
        initPlayer();
        // A scan may remove deleted files from playlists in SQLite; keep the store in step.
        const unsubscribeScan = onLibraryScanned(() => usePlaylistStore.getState().load());
        void startLibrarySync();
        usePlaylistStore.getState().load();
        // Covers of playlists deleted here or by sync since the last start.
        deleteUnusedCovers(usePlaylistStore.getState().playlists.map((p) => p.coverUri));
        cleanupCache();
        void useAuthStore.getState().restore();
        // Release builds look for a newer APK on GitHub a few seconds after start.
        const updateTimer = __DEV__
            ? undefined
            : setTimeout(() => void useUpdateStore.getState().check(), 4000);
        const unsubscribePush = listenForAnalysisPushes();
        return () => {
            if (updateTimer) clearTimeout(updateTimer);
            unsubscribePush();
            unsubscribeScan();
        };
    }, []);

    return (
        <GestureHandlerRootView style={{ flex: 1 }}>
            <SafeAreaProvider>
                <StatusBar style={scheme === "dark" ? "light" : "dark"} />
                <View
                    style={{ flex: 1 }}
                    importantForAccessibility={playerExpanded ? "no-hide-descendants" : "auto"}
                    accessibilityElementsHidden={playerExpanded}
                >
                    <Stack
                        screenOptions={{
                            headerShown: false,
                            contentStyle: { backgroundColor: theme.background },
                            animation: "fade",
                        }}
                    />
                    <MiniPlayer />
                    <MusicBottomNav />
                </View>
                <PlayerSheet />
                <UpdateSheet />
                <FeedbackHost />
            </SafeAreaProvider>
        </GestureHandlerRootView>
    );
}
