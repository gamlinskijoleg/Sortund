import React, { useCallback, useEffect, useState } from "react";
import { BackHandler, StyleSheet, View, useWindowDimensions } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
    interpolate,
    useAnimatedReaction,
    useAnimatedStyle,
    useSharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { closePlayer } from "../../navigation/routes";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useUiStore } from "../../store/useUiStore";
import { useAppTheme } from "../../theme/app-theme";
import { FullPlayer } from "./full-player";
import { PlayerSurfaceContext } from "./player-surface";
import {
    FOLLOWING_FINGER,
    pullCommits,
    settleSheet,
    sheetOffset,
    sheetTarget,
} from "./player-sheet-motion";

/**
 * The full player as a layer over the app, like the expanded state of the mini player: it slides
 * up over the current screen and is pulled down to collapse, with that screen visible behind it.
 * Rendered once in the root layout; `openPlayer()` / `closePlayer()` drive it, and the mini
 * player's swipe up drags it out (`playerPeek`). Its position is the shared `sheetOffset`.
 */
export function PlayerSheet() {
    const theme = useAppTheme();
    const { height } = useWindowDimensions();
    const expanded = useUiStore((s) => s.playerExpanded);
    const peek = useUiStore((s) => s.playerPeek);
    const hasTrack = usePlayerStore((s) => !!s.activeTrack && !!s.playerInstance);
    const open = expanded && hasTrack;
    // Mounted while open, while dragged and while it slides away; off-screen it costs nothing.
    const [mounted, setMounted] = useState(false);
    // Mounting follows `open` during render (React's "adjust state on prop change"); unmounting
    // waits until the sheet is below the screen again.
    if ((open || peek) && !mounted) setMounted(true);

    // Taps (mini player, chevron, back button, opening a track) animate here; a gesture starts
    // the animation itself on release, so the state change that follows must not restart it.
    useEffect(() => {
        if (open) {
            if (sheetTarget.get() !== 0) settleSheet(0);
        } else if (!peek && sheetTarget.get() !== height) {
            settleSheet(height);
        }
    }, [open, peek, height]);

    // Below the screen, neither open nor dragged: unmount. That is the end of a collapse, or a
    // swipe on the mini player that slid back (or never left the bottom edge).
    const idle = !open && !peek;
    const onHidden = useCallback(() => {
        const ui = useUiStore.getState();
        if (ui.playerExpanded || ui.playerPeek) return;
        setMounted(false);
    }, []);
    useAnimatedReaction(
        () => idle && sheetOffset.get() >= height - 1,
        (gone, wasGone) => {
            if (gone && wasGone !== true) scheduleOnRN(onHidden);
        }
    );

    // A track that disappears (library rescan) leaves nothing to show.
    useEffect(() => {
        if (expanded && !hasTrack) closePlayer();
    }, [expanded, hasTrack]);

    useEffect(() => {
        if (!open) return;
        const sub = BackHandler.addEventListener("hardwareBackPress", () => {
            closePlayer();
            return true;
        });
        return () => sub.remove();
    }, [open]);

    // Scroll position of the player content (it scrolls only when it does not fit the screen).
    const scrollY = useSharedValue(0);
    // A pull that starts while the content is scrolled down scrolls it back instead.
    const pulling = useSharedValue(false);

    // Vertical only, so the seek bar (its own pan wins inside it) and taps are left alone. It runs
    // together with the content's scroll view, which declares `simultaneousWith` this gesture.
    const pullDown = usePanGesture({
        activeOffsetY: 12,
        failOffsetY: -12,
        failOffsetX: [-24, 24],
        onActivate: () => {
            const atTop = scrollY.get() <= 0;
            pulling.set(atTop);
            if (atTop) sheetTarget.set(FOLLOWING_FINGER);
        },
        onUpdate: (e) => {
            if (pulling.get()) sheetOffset.set(Math.min(height, Math.max(0, e.translationY)));
        },
        onDeactivate: (e) => {
            if (!pulling.get()) return;
            pulling.set(false);
            if (pullCommits(e.translationY, e.velocityY, height)) {
                settleSheet(height, e.velocityY);
                scheduleOnRN(closePlayer);
            } else {
                settleSheet(0, e.velocityY);
            }
        },
    });

    const sheetStyle = useAnimatedStyle(() => ({ transform: [{ translateY: sheetOffset.get() }] }));
    const scrimStyle = useAnimatedStyle(() => ({
        opacity: interpolate(sheetOffset.get(), [0, height], [0.35, 0], "clamp"),
    }));

    if (!mounted || !hasTrack) return null;

    return (
        <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
            <Animated.View
                pointerEvents="none"
                style={[StyleSheet.absoluteFill, { backgroundColor: theme.shadow }, scrimStyle]}
            />
            <GestureDetector gesture={pullDown}>
                <Animated.View
                    accessibilityViewIsModal
                    pointerEvents={open ? "auto" : "none"}
                    style={[
                        StyleSheet.absoluteFill,
                        { backgroundColor: theme.background },
                        sheetStyle,
                    ]}
                >
                    <PlayerSurfaceContext.Provider value>
                        <FullPlayer
                            onClose={closePlayer}
                            sheetGesture={pullDown}
                            scrollY={scrollY}
                        />
                    </PlayerSurfaceContext.Provider>
                </Animated.View>
            </GestureDetector>
        </View>
    );
}
