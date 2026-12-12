import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { useAudioPlayerStatus, type AudioPlayer } from "expo-audio";
import { usePathname } from "expo-router";
import React from "react";
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { FadeInDown, FadeOutDown } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useT } from "../../i18n";
import { openPlayer } from "../../navigation/routes";
import { artistLabel } from "../../library/track-utils";
import { togglePlayback } from "../../player/music-player";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useUiStore } from "../../store/useUiStore";
import { useAppTheme } from "../../theme/app-theme";
import { Cover } from "../ui/primitives";
import { NAV_HEIGHT, TAB_ROUTES } from "./music-bottom-nav";
import {
    FOLLOWING_FINGER,
    pullCommits,
    setPlayerPeek,
    settleSheet,
    sheetOffset,
    sheetTarget,
} from "./player-sheet-motion";

const BAR_HEIGHT = 60;
const GAP = 8;

/** The mini player lives only on the four tab screens; pushed screens and forms stay clear. */
function useMiniPlayerVisible() {
    const pathname = usePathname();
    const hasTrack = usePlayerStore((s) => !!s.activeTrack && !!s.playerInstance);
    const chromeHidden = useUiStore((s) => s.bottomChromeHidden);
    return hasTrack && !chromeHidden && TAB_ROUTES.has(pathname);
}

/** Distance from the screen bottom to the top of the bottom panels (for floating bars). */
export function useBottomOverlayOffset() {
    const insets = useSafeAreaInsets();
    const pathname = usePathname();
    const chromeHidden = useUiStore((s) => s.bottomChromeHidden);
    const miniVisible = useMiniPlayerVisible();
    if (chromeHidden || !TAB_ROUTES.has(pathname)) return insets.bottom + GAP;
    return NAV_HEIGHT + insets.bottom + GAP + (miniVisible ? BAR_HEIGHT + GAP : 0);
}

/**
 * Bottom padding for scrollable content so the last row is not hidden under the tab bar and
 * the mini player. Tab screens draw under the panels (safe area "top" only); pushed screens
 * already respect the bottom safe area, so they only need breathing room.
 */
export function useBottomSpace(extra = 0) {
    const pathname = usePathname();
    const overlay = useBottomOverlayOffset();
    return (TAB_ROUTES.has(pathname) ? overlay + 16 : 24) + extra;
}

function Progress({ player }: { player: AudioPlayer }) {
    const theme = useAppTheme();
    const { currentTime, duration } = useAudioPlayerStatus(player);
    const percent = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
    return (
        <View style={[styles.progress, { backgroundColor: theme.surfaceStrong }]}>
            <View style={{ width: `${percent}%`, height: 2, backgroundColor: theme.text }} />
        </View>
    );
}

function Controls({ player }: { player: AudioPlayer }) {
    const theme = useAppTheme();
    const t = useT();
    const { playing } = useAudioPlayerStatus(player);
    const playNext = usePlayerStore((s) => s.playNext);
    return (
        <View style={styles.controls}>
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={t(playing ? "player.pause" : "player.play")}
                onPress={togglePlayback}
                style={({ pressed }) => [styles.ctrl, pressed && { opacity: 0.6 }]}
            >
                <MaterialCommunityIcons
                    name={playing ? "pause" : "play"}
                    size={28}
                    color={theme.text}
                />
            </Pressable>
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("player.next")}
                onPress={playNext}
                style={({ pressed }) => [styles.ctrl, pressed && { opacity: 0.6 }]}
            >
                <MaterialCommunityIcons name="skip-next" size={26} color={theme.text} />
            </Pressable>
        </View>
    );
}

/** Mini player above the tab bar on the tab screens. */
export function MiniPlayer() {
    const theme = useAppTheme();
    const t = useT();
    const insets = useSafeAreaInsets();
    const track = usePlayerStore((s) => s.activeTrack);
    const player = usePlayerStore((s) => s.playerInstance);
    const visible = useMiniPlayerVisible();
    const { height } = useWindowDimensions();

    // Swiping the bar up pulls the full player out from the bottom edge after the finger; released
    // far or fast enough it opens, otherwise it slides back down.
    const swipeUp = usePanGesture({
        activeOffsetY: -10,
        failOffsetX: [-20, 20],
        onActivate: () => {
            sheetTarget.set(FOLLOWING_FINGER);
            sheetOffset.set(height);
            scheduleOnRN(setPlayerPeek, true);
        },
        onUpdate: (e) => {
            sheetOffset.set(Math.min(height, Math.max(0, height + e.translationY)));
        },
        onDeactivate: (e) => {
            if (pullCommits(-e.translationY, -e.velocityY, height)) {
                settleSheet(0, e.velocityY);
                scheduleOnRN(openPlayer);
            } else {
                // The sheet slides back and unmounts once it is below the screen.
                settleSheet(height, e.velocityY);
                scheduleOnRN(setPlayerPeek, false);
            }
        },
    });

    if (!track || !player || !visible) return null;

    return (
        <Animated.View
            entering={FadeInDown.duration(250)}
            exiting={FadeOutDown.duration(200)}
            style={[styles.wrap, { bottom: NAV_HEIGHT + insets.bottom + GAP }]}
        >
            <GestureDetector gesture={swipeUp}>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${track.title}, ${artistLabel(track, t)}`}
                    accessibilityHint={t("player.openHint")}
                    onPress={openPlayer}
                    style={({ pressed }) => [
                        styles.bar,
                        {
                            backgroundColor: theme.elevated,
                            borderColor: theme.border,
                            shadowColor: theme.shadow,
                        },
                        pressed && { transform: [{ scale: 0.98 }] },
                    ]}
                >
                    <Cover uri={track.artwork} size={40} />
                    <View style={{ flex: 1 }}>
                        <Text style={[styles.title, { color: theme.text }]} numberOfLines={1}>
                            {track.title}
                        </Text>
                        <Text style={[styles.artist, { color: theme.textMuted }]} numberOfLines={1}>
                            {artistLabel(track, t)}
                        </Text>
                    </View>
                    <Controls player={player} />
                    <Progress player={player} />
                </Pressable>
            </GestureDetector>
        </Animated.View>
    );
}

const styles = StyleSheet.create({
    wrap: { position: "absolute", left: 8, right: 8 },
    bar: {
        height: BAR_HEIGHT,
        borderRadius: 12,
        borderWidth: StyleSheet.hairlineWidth,
        flexDirection: "row",
        alignItems: "center",
        paddingLeft: 10,
        paddingRight: 4,
        gap: 12,
        overflow: "hidden",
        elevation: 10,
        shadowOpacity: 0.3,
        shadowRadius: 16,
        shadowOffset: { width: 0, height: 8 },
    },
    title: { fontSize: 14, fontWeight: "600" },
    artist: { fontSize: 13, marginTop: 1 },
    controls: { flexDirection: "row", alignItems: "center" },
    ctrl: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
    progress: { position: "absolute", left: 10, right: 10, bottom: 0, height: 2 },
});
