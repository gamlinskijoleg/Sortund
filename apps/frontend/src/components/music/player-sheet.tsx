import React, { useEffect, useState } from "react";
import { BackHandler, StyleSheet, View, useWindowDimensions } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
    Easing,
    interpolate,
    useAnimatedStyle,
    useSharedValue,
    withSpring,
    withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { closePlayer } from "../../navigation/routes";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useUiStore } from "../../store/useUiStore";
import { useAppTheme } from "../../theme/app-theme";
import { FullPlayer } from "./full-player";

/**
 * The full player as a layer over the app, like the expanded state of the mini player: it slides
 * up over the current screen and is pulled down to collapse, with that screen visible behind it.
 * Rendered once in the root layout; `openPlayer()` / `closePlayer()` drive it.
 */
export function PlayerSheet() {
    const theme = useAppTheme();
    const { height } = useWindowDimensions();
    const expanded = useUiStore((s) => s.playerExpanded);
    const hasTrack = usePlayerStore((s) => !!s.activeTrack && !!s.playerInstance);
    const open = expanded && hasTrack;
    // Mounted while open and while the collapse animation runs; off-screen it costs nothing.
    const [mounted, setMounted] = useState(false);
    // Mounting follows `open` during render (React's "adjust state on prop change"); unmounting
    // waits for the collapse animation below.
    if (open && !mounted) setMounted(true);
    const offset = useSharedValue(height);

    useEffect(() => {
        if (open) {
            offset.set(withTiming(0, { duration: 320, easing: Easing.out(Easing.cubic) }));
        } else {
            offset.set(
                withTiming(height, { duration: 240, easing: Easing.in(Easing.cubic) }, (done) => {
                    if (done) scheduleOnRN(setMounted, false);
                })
            );
        }
    }, [open, height, offset]);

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
            pulling.set(scrollY.get() <= 0);
        },
        onUpdate: (e) => {
            if (pulling.get()) offset.set(Math.max(0, e.translationY));
        },
        onDeactivate: (e) => {
            if (!pulling.get()) return;
            pulling.set(false);
            if (e.translationY > height * 0.2 || (e.translationY > 40 && e.velocityY > 900)) {
                scheduleOnRN(closePlayer);
            } else {
                offset.set(withSpring(0, { damping: 22, stiffness: 260 }));
            }
        },
    });

    const sheetStyle = useAnimatedStyle(() => ({ transform: [{ translateY: offset.get() }] }));
    const scrimStyle = useAnimatedStyle(() => ({
        opacity: interpolate(offset.get(), [0, height], [0.35, 0]),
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
                    style={[
                        StyleSheet.absoluteFill,
                        { backgroundColor: theme.background },
                        sheetStyle,
                    ]}
                >
                    <FullPlayer onClose={closePlayer} sheetGesture={pullDown} scrollY={scrollY} />
                </Animated.View>
            </GestureDetector>
        </View>
    );
}
