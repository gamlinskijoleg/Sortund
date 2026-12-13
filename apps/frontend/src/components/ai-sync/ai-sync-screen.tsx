import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { router, useFocusEffect } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    ActivityIndicator,
    BackHandler,
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    View,
    type FlatList,
} from "react-native";
import { FlatList as GestureFlatList, GestureDetector } from "react-native-gesture-handler";
import { useDragSelect } from "./use-drag-select";
import Animated, {
    Easing,
    FadeInDown,
    FadeOutDown,
    useAnimatedStyle,
    useSharedValue,
    withTiming,
} from "react-native-reanimated";
import { AppScreen } from "../app-screen";
import { TRACK_ROW_HEIGHT, TrackListItem } from "../shared/track-list-item";
import {
    AppButton,
    ConfidenceBar,
    EmptyState,
    IconButton,
    Notice,
    ProfileButton,
    ScreenTitle,
} from "../ui/primitives";
import { useBottomOverlayOffset, useBottomSpace } from "../music/mini-player";
import { openTrack } from "../../navigation/routes";
import { analyzeTracks, retryFailed, useAnalysisStore } from "../../analysis/manager";
import {
    dismissUsageCard,
    pickAnalysisFilter,
    shouldShowUsageCard,
    visibleFilters,
    type AnalysisFilter,
    type UsageDismissal,
    usageDismissalSchema,
} from "../../analysis/screen-state";
import { registerForPushNotifications } from "../../notifications/push";
import { kvGet, kvSet } from "../../data/db";
import type { AnalysisStatus, MusicTrack } from "../../data/types";
import { useT, type TranslationKey } from "../../i18n";
import { useAuthStore } from "../../store/useAuthStore";
import { useLibraryStore } from "../../store/useLibraryStore";
import { useUiStore } from "../../store/useUiStore";
import { useAppTheme } from "../../theme/app-theme";

const USAGE_DISMISSAL_KEY = "ai.usageCardDismissed";

const STATUS_ICON: Partial<Record<AnalysisStatus, keyof typeof MaterialCommunityIcons.glyphMap>> = {
    queued: "clock-outline",
    done: "check",
    failed: "alert-outline",
};

/** Status as a single icon; a new (not analysed) track needs no mark. */
function StatusIcon({ status }: { status: AnalysisStatus }) {
    const theme = useAppTheme();
    const t = useT();
    if (status === "none") return null;
    const label = t(`ai.status.${status}`);
    const color = status === "done" ? theme.textSubtle : theme.text;
    return (
        <View style={styles.status} accessible accessibilityLabel={label}>
            {status === "processing" ? (
                <ActivityIndicator size={16} color={color} />
            ) : (
                <MaterialCommunityIcons name={STATUS_ICON[status]} size={18} color={color} />
            )}
        </View>
    );
}

const CHECK_SLOT = 34;
/**
 * The selection bar has a fixed height like a tab bar, so its labels grow with the system font
 * only a little instead of wrapping into several lines.
 */
const BAR_FONT_SCALE = 1.15; // check (22) + the row's gap (12)

/**
 * Selection check that slides in from the left and pushes the row content aside. It is always
 * mounted so that switching selection mode animates the rows already on screen.
 */
function Check({ on, visible }: { on: boolean; visible: boolean }) {
    const theme = useAppTheme();
    const progress = useSharedValue(visible ? 1 : 0);
    useEffect(() => {
        progress.set(
            withTiming(visible ? 1 : 0, {
                duration: 220,
                easing: Easing.out(Easing.cubic),
            })
        );
    }, [visible, progress]);
    const slot = useAnimatedStyle(() => ({ width: progress.get() * CHECK_SLOT }));
    const mark = useAnimatedStyle(() => ({
        opacity: progress.get(),
        transform: [{ translateX: (progress.get() - 1) * CHECK_SLOT }],
    }));
    return (
        // The negative margin cancels the row gap while the slot is collapsed.
        <Animated.View style={[styles.checkSlot, slot]}>
            <Animated.View
                style={[
                    styles.check,
                    {
                        borderColor: on ? theme.accent : theme.textSubtle,
                        backgroundColor: on ? theme.accent : "transparent",
                    },
                    mark,
                ]}
            >
                {on && <MaterialCommunityIcons name="check" size={14} color={theme.inverseText} />}
            </Animated.View>
        </Animated.View>
    );
}

function readDismissal(): UsageDismissal | null {
    try {
        const raw = kvGet(USAGE_DISMISSAL_KEY);
        const parsed = raw ? usageDismissalSchema.safeParse(JSON.parse(raw)) : null;
        return parsed?.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** Sending tracks for analysis and following their status. */
export default function AiAnalyzeScreen() {
    const t = useT();
    const theme = useAppTheme();
    const tracks = useLibraryStore((s) => s.tracks);
    const signedIn = useAuthStore((s) => s.status === "signedIn");
    const email = useAuthStore((s) => s.user?.email);
    const usage = useAnalysisStore((s) => s.usage);
    const stopReason = useAnalysisStore((s) => s.stopReason);
    const activeModel = useAnalysisStore((s) => s.activeModelVersion);
    const setChromeHidden = useUiStore((s) => s.setBottomChromeHidden);

    const [chosenFilter, setChosenFilter] = useState<AnalysisFilter | null>(null);
    const [selecting, setSelecting] = useState(false);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [dismissal, setDismissal] = useState<UsageDismissal | null>(readDismissal);

    // While selecting, the selection bar replaces the mini player and the tab bar.
    const selectionBarBottom = useBottomOverlayOffset();
    const bottomSpace = useBottomSpace(selecting ? 70 : 0);
    useEffect(() => {
        setChromeHidden(selecting);
        return () => setChromeHidden(false);
    }, [selecting, setChromeHidden]);

    // Back (button or gesture) leaves selection mode instead of leaving the screen / the app.
    useEffect(() => {
        if (!selecting) return;
        const sub = BackHandler.addEventListener("hardwareBackPress", () => {
            setSelecting(false);
            setSelected(new Set());
            return true;
        });
        return () => sub.remove();
    }, [selecting]);

    useFocusEffect(
        useCallback(() => {
            void useAnalysisStore.getState().refreshUsage();
            return () => {
                setSelecting(false);
                setSelected(new Set());
            };
        }, [])
    );

    const status = (x: MusicTrack): AnalysisStatus =>
        x.analysisStatus ?? (x.isAnalyzed ? "done" : "none");
    const groups = useMemo(() => {
        const notAnalyzed = tracks.filter((x) => status(x) === "none");
        const failed = tracks.filter((x) => status(x) === "failed");
        const pending = tracks.filter((x) => ["queued", "processing"].includes(status(x)));
        const done = tracks.filter((x) => status(x) === "done");
        const outdated = done.filter(
            (x) => activeModel && x.modelVersion && x.modelVersion !== activeModel
        );
        return { notAnalyzed, failed, pending, done, outdated };
    }, [tracks, activeModel]);

    const counts = {
        all: tracks.length,
        none: groups.notAnalyzed.length,
        pending: groups.pending.length,
        failed: groups.failed.length,
        done: groups.done.length,
    };
    const filter = pickAnalysisFilter(counts, chosenFilter);

    const visible =
        filter === "all"
            ? tracks
            : filter === "none"
              ? groups.notAnalyzed
              : filter === "pending"
                ? groups.pending
                : filter === "failed"
                  ? groups.failed
                  : groups.done;

    // The notification permission is asked here, when the user starts an analysis.
    const askForPushes = () => void registerForPushNotifications({ askPermission: true });
    const analyze = (list: MusicTrack[], force = false) => {
        askForPushes();
        void analyzeTracks(list, { force });
    };

    const toggle = (assetId: string) => {
        const next = new Set(selected);
        if (next.has(assetId)) next.delete(assetId);
        else next.add(assetId);
        setSelected(next);
    };

    // Holding a row and dragging (or dragging along the checks) selects a range at once.
    const listRef = useRef<FlatList<MusicTrack>>(null);
    const visibleIds = useMemo(() => visible.map((x) => x.assetId), [visible]);
    const drag = useDragSelect({
        ids: visibleIds,
        selected,
        setSelected,
        selecting,
        onStart: () => setSelecting(true),
        listRef,
        rowHeight: TRACK_ROW_HEIGHT,
    });

    const exitSelection = () => {
        setSelecting(false);
        setSelected(new Set());
    };

    const runSelected = () => {
        const list = tracks.filter(
            (x) => selected.has(x.assetId) && !["queued", "processing"].includes(status(x))
        );
        exitSelection();
        analyze(list);
    };

    const allVisibleSelected = visible.length > 0 && visible.every((x) => selected.has(x.assetId));
    const toggleAll = () =>
        setSelected(allVisibleSelected ? new Set() : new Set(visible.map((x) => x.assetId)));

    if (!signedIn) {
        return (
            <AppScreen edges={["top"]}>
                <View style={{ paddingHorizontal: 16 }}>
                    <ScreenTitle title={t("ai.title")} right={<ProfileButton email={email} />} />
                </View>
                <EmptyState
                    icon="creation"
                    text={t("ai.loginRequired")}
                    action={
                        <AppButton
                            compact
                            label={t("ai.login")}
                            onPress={() => router.push("/auth/login")}
                        />
                    }
                />
            </AppScreen>
        );
    }

    const tabLabels: Record<AnalysisFilter, TranslationKey> = {
        all: "ai.filter.all",
        none: "ai.filter.none",
        pending: "ai.filter.pending",
        failed: "ai.filter.failed",
        done: "ai.filter.done",
    };
    const showUsage =
        usage !== null && shouldShowUsageCard(usage, groups.notAnalyzed.length, dismissal);

    const header = (
        <View
            style={{ paddingHorizontal: 16, gap: 12, paddingBottom: 6 }}
            onLayout={drag.onHeaderLayout}
        >
            <ScreenTitle
                title={t("ai.title")}
                right={
                    <>
                        <IconButton
                            icon={selecting ? "close" : "checkbox-multiple-marked-outline"}
                            label={t(selecting ? "ai.selectExit" : "ai.select")}
                            onPress={() => (selecting ? exitSelection() : setSelecting(true))}
                        />
                        <ProfileButton email={email} />
                    </>
                }
            />

            {showUsage && usage && (
                <View style={[styles.usage, { backgroundColor: theme.surface }]}>
                    <View style={styles.usageHead}>
                        <Text style={{ color: theme.textMuted, fontSize: 14, flex: 1 }}>
                            {t("ai.limitTitle")}
                        </Text>
                        <Text style={{ color: theme.textSubtle, fontSize: 14 }}>
                            <Text style={{ color: theme.text, fontSize: 18, fontWeight: "700" }}>
                                {usage.used}
                            </Text>
                            {` ${t("ai.of")} ${usage.limit}`}
                        </Text>
                        <IconButton
                            icon="close"
                            size={18}
                            color={theme.textSubtle}
                            label={t("common.close")}
                            onPress={() => {
                                const next = dismissUsageCard(usage);
                                kvSet(USAGE_DISMISSAL_KEY, JSON.stringify(next));
                                setDismissal(next);
                            }}
                        />
                    </View>
                    <ConfidenceBar value={usage.limit ? usage.used / usage.limit : 1} height={6} />
                    <Text style={{ color: theme.textSubtle, fontSize: 12 }}>
                        {t("ai.left", { n: Math.max(0, usage.limit - usage.used) })}
                    </Text>
                </View>
            )}

            {stopReason === "limit" && (
                <Notice
                    tone="warning"
                    text={
                        usage
                            ? t("ai.limitReached", { used: usage.used, limit: usage.limit })
                            : t("ai.limitReachedShort")
                    }
                />
            )}
            {stopReason === "network" && <Notice tone="error" text={t("auth.network")} />}

            <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                {groups.notAnalyzed.length > 0 ? (
                    <AppButton
                        compact
                        icon="creation"
                        label={t("ai.analyzeNew", { n: groups.notAnalyzed.length })}
                        onPress={() => analyze(groups.notAnalyzed)}
                        style={{ flex: 1 }}
                    />
                ) : (
                    <View style={styles.allDone}>
                        {groups.pending.length > 0 ? (
                            <ActivityIndicator size={16} color={theme.textMuted} />
                        ) : (
                            <MaterialCommunityIcons
                                name="check-circle-outline"
                                size={18}
                                color={theme.textMuted}
                            />
                        )}
                        <Text style={{ color: theme.textMuted, fontSize: 14 }}>
                            {t(groups.pending.length > 0 ? "ai.inProgress" : "ai.allDone")}
                        </Text>
                    </View>
                )}
                {groups.failed.length > 0 && (
                    <AppButton
                        compact
                        variant="secondary"
                        icon="refresh"
                        label={t("ai.retry", { n: groups.failed.length })}
                        onPress={() => {
                            askForPushes();
                            void retryFailed(groups.failed);
                        }}
                    />
                )}
            </View>
            {groups.outdated.length > 0 && (
                // Re-analysis after a model update
                <AppButton
                    compact
                    variant="ghost"
                    label={t("ai.refreshOld", { n: groups.outdated.length })}
                    onPress={() => analyze(groups.outdated, true)}
                />
            )}

            <ScrollView
                showsVerticalScrollIndicator={false}
                showsHorizontalScrollIndicator={false}
                horizontal
                style={{ marginHorizontal: -16, marginTop: 4 }}
                contentContainerStyle={{ paddingHorizontal: 16, gap: 6 }}
            >
                {visibleFilters(counts).map((key) => {
                    const on = key === filter;
                    return (
                        <Pressable
                            key={key}
                            accessibilityRole="tab"
                            accessibilityState={{ selected: on }}
                            onPress={() => setChosenFilter(key)}
                            style={[
                                styles.tab,
                                { backgroundColor: on ? theme.accent : theme.surface },
                            ]}
                        >
                            <Text
                                style={{
                                    color: on ? theme.inverseText : theme.textMuted,
                                    fontWeight: "600",
                                    fontSize: 13,
                                }}
                            >
                                {t(tabLabels[key])}
                            </Text>
                            <Text
                                style={{
                                    color: on ? theme.inverseTextMuted : theme.textSubtle,
                                    fontWeight: "600",
                                    fontSize: 13,
                                }}
                            >
                                {counts[key]}
                            </Text>
                        </Pressable>
                    );
                })}
            </ScrollView>
        </View>
    );

    return (
        <AppScreen edges={["top"]}>
            <GestureDetector gesture={drag.gesture}>
                <GestureFlatList
                    ref={listRef}
                    requireToFail={drag.columnDrag}
                    scrollEnabled={!drag.dragging}
                    onScroll={drag.onScroll}
                    scrollEventThrottle={16}
                    onLayout={drag.onListLayout}
                    onContentSizeChange={drag.onContentSizeChange}
                    showsVerticalScrollIndicator={false}
                    showsHorizontalScrollIndicator={false}
                    data={visible}
                    keyExtractor={(x) => x.assetId}
                    ListHeaderComponent={header}
                    renderItem={({ item }) => (
                        <TrackListItem
                            track={item}
                            showStatus={false}
                            selected={selecting && selected.has(item.assetId)}
                            subtitle={
                                item.analysisStatus === "failed" && item.analysisError
                                    ? item.analysisError
                                    : undefined
                            }
                            leadingSlot={
                                <Check
                                    on={selecting && selected.has(item.assetId)}
                                    visible={selecting}
                                />
                            }
                            onPress={() =>
                                selecting ? toggle(item.assetId) : openTrack(item.assetId)
                            }
                            // A long press is the start of a drag selection (useDragSelect).
                            // A filtered tab already says what state its tracks are in.
                            trailingActionSlot={
                                filter === "all" ? <StatusIcon status={status(item)} /> : undefined
                            }
                        />
                    )}
                    getItemLayout={(_, index) => ({
                        length: TRACK_ROW_HEIGHT,
                        offset: TRACK_ROW_HEIGHT * index,
                        index,
                    })}
                    ListEmptyComponent={
                        <EmptyState icon="playlist-check" text={t("ai.emptyFilter")} />
                    }
                    contentContainerStyle={{ paddingBottom: bottomSpace }}
                    removeClippedSubviews
                    windowSize={7}
                />
            </GestureDetector>
            {selecting && (
                <Animated.View
                    entering={FadeInDown.duration(200)}
                    exiting={FadeOutDown.duration(150)}
                    style={[
                        styles.selBar,
                        { bottom: selectionBarBottom, backgroundColor: theme.accent },
                    ]}
                >
                    <Pressable
                        accessibilityRole="button"
                        onPress={toggleAll}
                        hitSlop={6}
                        style={{ paddingVertical: 8, paddingRight: 8 }}
                    >
                        <Text
                            style={{
                                color: theme.inverseTextMuted,
                                fontSize: 14,
                                fontWeight: "600",
                            }}
                            numberOfLines={1}
                            maxFontSizeMultiplier={BAR_FONT_SCALE}
                        >
                            {t(allVisibleSelected ? "ai.selectNone" : "ai.selectAll")}
                        </Text>
                    </Pressable>
                    <Text
                        style={{
                            color: theme.inverseText,
                            fontSize: 15,
                            fontWeight: "600",
                            flex: 1,
                            textAlign: "center",
                        }}
                        numberOfLines={1}
                        maxFontSizeMultiplier={BAR_FONT_SCALE}
                    >
                        {t("ai.selected", { n: selected.size })}
                    </Text>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ disabled: selected.size === 0 }}
                        disabled={selected.size === 0}
                        onPress={runSelected}
                        style={[
                            styles.selBtn,
                            {
                                backgroundColor: theme.inverseText,
                                opacity: selected.size === 0 ? 0.5 : 1,
                            },
                        ]}
                    >
                        <Text
                            style={{ color: theme.text, fontWeight: "700", fontSize: 14 }}
                            numberOfLines={1}
                            maxFontSizeMultiplier={BAR_FONT_SCALE}
                        >
                            {t("ai.analyze")}
                        </Text>
                    </Pressable>
                </Animated.View>
            )}
        </AppScreen>
    );
}

const styles = StyleSheet.create({
    usage: { borderRadius: 16, padding: 16, gap: 10 },
    usageHead: { flexDirection: "row", alignItems: "center", gap: 6 },
    allDone: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8, height: 44 },
    status: { width: 40, alignItems: "center", justifyContent: "center" },
    checkSlot: { height: 22, marginRight: -12, overflow: "hidden" },
    check: {
        width: 22,
        height: 22,
        borderRadius: 11,
        borderWidth: 2,
        alignItems: "center",
        justifyContent: "center",
    },
    tab: {
        height: 34,
        paddingHorizontal: 13,
        borderRadius: 17,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
    },
    selBar: {
        position: "absolute",
        left: 8,
        right: 8,
        height: 60,
        borderRadius: 14,
        flexDirection: "row",
        alignItems: "center",
        paddingLeft: 16,
        paddingRight: 8,
        elevation: 12,
    },
    selBtn: { height: 44, paddingHorizontal: 18, borderRadius: 22, justifyContent: "center" },
});
