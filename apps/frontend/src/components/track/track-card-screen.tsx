import { MaterialCommunityIcons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import React, { useState } from "react";
import {
    ActivityIndicator,
    Alert,
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    View,
} from "react-native";
import { AppScreen } from "../app-screen";
import {
    AppButton,
    Card,
    Chip,
    ConfidenceBar,
    Cover,
    EmptyState,
    IconButton,
    ListRow,
    PopoverMenu,
    Section,
    Sheet,
    TopBar,
    type IconName,
    CountPill,
} from "../ui/primitives";
import { AddToPlaylistSheet } from "./add-to-playlist-sheet";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useAuthStore } from "../../store/useAuthStore";
import { analyzeTracks } from "../../analysis/manager";
import { registerForPushNotifications } from "../../notifications/push";
import { getLyrics } from "../../data/db";
import { toggleFavourite } from "../../data/library";
import { artistLabel } from "../../library/track-utils";
import { summaryChips, trackSubline } from "../../library/track-summary";
import { writeTagsWithFeedback } from "./write-tags";
import { folderOf } from "../../library/duplicates";
import type { MusicTrack, TagCategory } from "../../data/types";
import { useT, useValueLabel, type TranslationKey } from "../../i18n";
import { useAppTheme } from "../../theme/app-theme";
import { playQueue } from "../../player/play-queue";
import { useBottomSpace } from "../music/mini-player";
import { openPlayer } from "../../navigation/routes";

const CATEGORY_TITLES: Partial<Record<TagCategory, TranslationKey>> = {
    genre: "track.genre",
    style: "track.style",
    mood: "track.mood",
    vocal: "track.vocal",
    instrument: "track.instruments",
    language: "track.language",
    theme: "track.themes",
};
/** Lines of lyrics shown before "show more". */
const LYRICS_PREVIEW_LINES = 6;

const CATEGORY_ORDER: TagCategory[] = [
    "genre",
    "style",
    "mood",
    "vocal",
    "instrument",
    "language",
    "theme",
];

/** The notification permission is asked when the user starts an analysis (REQ 17). */
function startAnalysis(track: MusicTrack, force = false) {
    void registerForPushNotifications({ askPermission: true });
    void analyzeTracks([track], { force });
}

/** Not analysed / in progress / failed: what the user can do about it. */
function AnalysisState({ track }: { track: MusicTrack }) {
    const t = useT();
    const theme = useAppTheme();
    const signedIn = useAuthStore((s) => s.status === "signedIn");
    const status = track.analysisStatus ?? (track.isAnalyzed ? "done" : "none");
    if (status === "done") return null;

    const busy = status === "queued" || status === "processing";
    const text =
        status === "failed"
            ? (track.analysisError ?? t("ai.status.failed"))
            : busy
              ? t(status === "queued" ? "ai.status.queued" : "ai.status.processing")
              : t("track.notAnalyzed");

    if (status === "none" && !signedIn) {
        return (
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("track.guestHint")}
                onPress={() => router.push("/auth/login")}
                style={({ pressed }) => [styles.hint, pressed && { opacity: 0.6 }]}
            >
                <MaterialCommunityIcons name="creation-outline" size={18} color={theme.textMuted} />
                <Text style={{ color: theme.textMuted, fontSize: 14, flex: 1 }}>
                    {t("track.guestHint")}
                </Text>
                <MaterialCommunityIcons name="chevron-right" size={18} color={theme.textSubtle} />
            </Pressable>
        );
    }

    return (
        <Card style={{ padding: 16, gap: 14, marginBottom: 22 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                {busy ? (
                    <ActivityIndicator color={theme.text} />
                ) : (
                    <MaterialCommunityIcons
                        name={status === "failed" ? "alert-outline" : "creation-outline"}
                        size={22}
                        color={theme.text}
                    />
                )}
                <Text style={{ color: theme.text, fontSize: 15, flex: 1 }}>{text}</Text>
            </View>
            {!busy &&
                (signedIn ? (
                    <AppButton
                        compact
                        icon={status === "failed" ? "refresh" : "creation"}
                        label={t(status === "failed" ? "common.retry" : "track.analyze")}
                        onPress={() => startAnalysis(track)}
                    />
                ) : (
                    <AppButton
                        compact
                        variant="secondary"
                        label={t("ai.login")}
                        onPress={() => router.push("/auth/login")}
                    />
                ))}
        </Card>
    );
}

/** Round icon action next to the play button (favourite, playlist, similar). */
function RoundAction({
    icon,
    label,
    onPress,
}: {
    icon: IconName;
    label: string;
    onPress: () => void;
}) {
    const theme = useAppTheme();
    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={label}
            onPress={onPress}
            hitSlop={4}
            style={({ pressed }) => [
                styles.round,
                {
                    backgroundColor: pressed ? theme.surfaceStrong : theme.surface,
                    transform: [{ scale: pressed ? 0.92 : 1 }],
                },
            ]}
        >
            <MaterialCommunityIcons name={icon} size={22} color={theme.text} />
        </Pressable>
    );
}

/** Track card: short summary up front, the full analysis on request (REQ 38). */
export default function TrackCardScreen() {
    const bottomSpace = useBottomSpace();
    const { assetId } = useLocalSearchParams<{ assetId: string }>();
    const t = useT();
    const label = useValueLabel();
    const theme = useAppTheme();
    const track = usePlayerStore((s) => s.allTracks.find((x) => x.assetId === assetId));
    const library = usePlayerStore((s) => s.libraryTracks);
    const signedIn = useAuthStore((s) => s.status === "signedIn");
    const copies = usePlayerStore(
        (s) =>
            s.duplicateGroups.find((g) => g.copies.some((c) => c.assetId === assetId))?.copies
                .length ?? 0
    );
    const [playlistOpen, setPlaylistOpen] = useState(false);
    const [lyricsOpen, setLyricsOpen] = useState(false);
    // Lines of the full lyrics at the card's width: a long single paragraph (Whisper) is cut at
    // six lines too, so counting line breaks is not enough to know whether "more" is needed.
    const [lyricsLines, setLyricsLines] = useState(0);
    const [analysisOpen, setAnalysisOpen] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const [fileInfoOpen, setFileInfoOpen] = useState(false);

    if (!track) {
        return (
            <AppScreen>
                <View style={{ paddingHorizontal: 8 }}>
                    <TopBar />
                </View>
                <EmptyState icon="music-note-off" text={t("track.notFound")} />
            </AppScreen>
        );
    }

    // Not part of the in-memory library; read again whenever the track was reloaded.
    const lyrics = getLyrics(track);
    const removed = new Set((track.removedTags ?? []).map((x) => x.toLowerCase()));
    const grouped = new Map<TagCategory, NonNullable<MusicTrack["tagDetails"]>>();
    for (const tag of track.tagDetails ?? []) {
        if (removed.has(tag.label.toLowerCase()) || !CATEGORY_TITLES[tag.category]) continue;
        grouped.set(tag.category, [...(grouped.get(tag.category) ?? []), tag]);
    }
    const groups = CATEGORY_ORDER.filter((c) => grouped.has(c));
    const chips = summaryChips(track);
    const subline = trackSubline(track);
    const edit = () =>
        router.push({ pathname: "/track/edit/[assetId]", params: { assetId: track.assetId } });

    const play = () => {
        const index = library.findIndex((x) => x.assetId === track.assetId);
        // A hidden duplicate is not in the library list, so it plays on its own.
        if (index < 0) playQueue([track], 0);
        else playQueue(library, index);
        openPlayer();
    };

    const fileInfo: [string, string | undefined][] = [
        [t("track.fileName"), track.filename],
        [t("track.folder"), folderOf(track.sourceUri)],
        [t("track.source"), track.analysis_source],
    ];

    return (
        <AppScreen>
            <View style={{ paddingHorizontal: 8 }}>
                <TopBar
                    right={
                        <>
                            <IconButton
                                icon="pencil-outline"
                                label={t("track.edit")}
                                onPress={edit}
                            />
                            <IconButton
                                icon="dots-horizontal"
                                label={t("track.more")}
                                onPress={() => setMenuOpen(true)}
                            />
                        </>
                    }
                />
            </View>
            <ScrollView
                showsVerticalScrollIndicator={false}
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: bottomSpace }}
            >
                <View style={styles.hero}>
                    <Cover
                        uri={track.artwork}
                        size={200}
                        radius={12}
                        style={[styles.heroCover, { shadowColor: theme.shadow }]}
                    />
                    <Text style={[styles.title, { color: theme.text }]}>{track.title}</Text>
                    <Text style={{ color: theme.textMuted, fontSize: 16, marginTop: 4 }}>
                        {artistLabel(track, t)}
                    </Text>
                    {!!subline && (
                        <Text style={{ color: theme.textSubtle, fontSize: 13, marginTop: 2 }}>
                            {subline}
                        </Text>
                    )}
                    {chips.length > 0 && (
                        <View style={styles.chips}>
                            {chips.map((chip) => (
                                <View
                                    key={chip.key}
                                    style={[styles.factChip, { borderColor: theme.surfaceStrong }]}
                                >
                                    <Text
                                        style={{ color: theme.textMuted, fontSize: 13 }}
                                        numberOfLines={1}
                                    >
                                        {chip.translate ? label(chip.text) : chip.text}
                                    </Text>
                                </View>
                            ))}
                        </View>
                    )}
                </View>

                <View style={styles.actions}>
                    <AppButton
                        icon="play"
                        label={t("track.play")}
                        onPress={play}
                        style={{ flex: 1 }}
                    />
                    <RoundAction
                        icon={track.isFavourite ? "heart" : "heart-outline"}
                        label={t(track.isFavourite ? "track.unfavourite" : "track.favourite")}
                        onPress={() => toggleFavourite(track.assetId)}
                    />
                    <RoundAction
                        icon="playlist-plus"
                        label={t("track.toPlaylist")}
                        onPress={() => setPlaylistOpen(true)}
                    />
                    <RoundAction
                        icon="waveform"
                        label={t("track.similarShort")}
                        onPress={() =>
                            router.push({
                                pathname: "/similar/[assetId]",
                                params: { assetId: track.assetId },
                            })
                        }
                    />
                </View>

                <AnalysisState track={track} />

                {groups.length > 0 && (
                    <View style={{ marginBottom: 22 }}>
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={t(
                                analysisOpen ? "track.analysisHide" : "track.analysisDetails"
                            )}
                            accessibilityState={{ expanded: analysisOpen }}
                            onPress={() => setAnalysisOpen(!analysisOpen)}
                            style={styles.disclosure}
                        >
                            <MaterialCommunityIcons
                                name="creation-outline"
                                size={18}
                                color={theme.textMuted}
                            />
                            <Text style={{ color: theme.text, fontSize: 15, flex: 1 }}>
                                {t(analysisOpen ? "track.analysisHide" : "track.analysisDetails")}
                            </Text>
                            <MaterialCommunityIcons
                                name={analysisOpen ? "chevron-up" : "chevron-down"}
                                size={20}
                                color={theme.textSubtle}
                            />
                        </Pressable>
                        {analysisOpen && (
                            <Card style={{ paddingHorizontal: 16, marginTop: 6 }}>
                                {groups.map((category, i) => (
                                    <View
                                        key={category}
                                        style={[
                                            styles.tagGroup,
                                            i > 0 && {
                                                borderTopWidth: StyleSheet.hairlineWidth,
                                                borderTopColor: theme.border,
                                            },
                                        ]}
                                    >
                                        <Text
                                            style={{
                                                color: theme.textSubtle,
                                                fontSize: 13,
                                                marginBottom: 8,
                                            }}
                                        >
                                            {t(CATEGORY_TITLES[category]!)}
                                        </Text>
                                        {grouped.get(category)!.map((tag) => (
                                            <View key={tag.label} style={styles.tagRow}>
                                                <Text
                                                    style={{
                                                        color: theme.text,
                                                        fontSize: 15,
                                                        flex: 1,
                                                    }}
                                                    numberOfLines={1}
                                                >
                                                    {label(tag.label)}
                                                </Text>
                                                <View style={{ width: 110 }}>
                                                    <ConfidenceBar value={tag.confidence} />
                                                </View>
                                                <Text
                                                    style={[
                                                        styles.percent,
                                                        { color: theme.textSubtle },
                                                    ]}
                                                >
                                                    {Math.round(tag.confidence * 100)}%
                                                </Text>
                                            </View>
                                        ))}
                                    </View>
                                ))}
                                {signedIn && (
                                    // REQ 34: re-analysis on request (after a model update or to
                                    // refresh lyrics and metadata); it bypasses the server cache.
                                    <Pressable
                                        accessibilityRole="button"
                                        accessibilityLabel={t("track.refreshAnalysis")}
                                        onPress={() => startAnalysis(track, true)}
                                        hitSlop={10}
                                        style={[
                                            styles.refresh,
                                            {
                                                borderTopWidth: StyleSheet.hairlineWidth,
                                                borderTopColor: theme.border,
                                            },
                                        ]}
                                    >
                                        <MaterialCommunityIcons
                                            name="refresh"
                                            size={16}
                                            color={theme.text}
                                        />
                                        <Text
                                            style={{
                                                color: theme.text,
                                                fontWeight: "600",
                                                fontSize: 14,
                                            }}
                                        >
                                            {t("track.refreshAnalysis")}
                                        </Text>
                                    </Pressable>
                                )}
                            </Card>
                        )}
                    </View>
                )}

                {copies > 1 && (
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${t("duplicates.title")}, ${t("duplicates.copies", { n: copies })}`}
                        onPress={() => router.push("/library/duplicates")}
                        style={({ pressed }) => [styles.disclosure, pressed && { opacity: 0.6 }]}
                    >
                        <MaterialCommunityIcons
                            name="content-duplicate"
                            size={18}
                            color={theme.textMuted}
                        />
                        <Text style={{ color: theme.textMuted, fontSize: 14, flex: 1 }}>
                            {t("duplicates.title")}
                        </Text>
                        <CountPill n={copies} />
                        <MaterialCommunityIcons
                            name="chevron-right"
                            size={18}
                            color={theme.textSubtle}
                        />
                    </Pressable>
                )}

                {/* Without own tags the section is noise; tags are added from "Edit". */}
                {(track.userTags ?? []).length > 0 && (
                    <Section title={t("edit.userTags")}>
                        <View style={styles.wrap}>
                            {(track.userTags ?? []).map((tag) => (
                                <Chip key={tag} label={tag} />
                            ))}
                            <Chip label={t("common.add")} icon="plus" tone="muted" onPress={edit} />
                        </View>
                    </Section>
                )}

                {!!lyrics && (
                    <Section title={t("track.lyrics")}>
                        <Card style={{ padding: 16, gap: 12 }}>
                            {track.lyricsSource === "whisper" && (
                                <Text style={{ color: theme.textSubtle, fontSize: 12 }}>
                                    {t("track.lyricsFragment")}
                                </Text>
                            )}
                            <Text
                                style={[styles.lyrics, { color: theme.textMuted }]}
                                numberOfLines={lyricsOpen ? undefined : LYRICS_PREVIEW_LINES}
                            >
                                {lyrics}
                            </Text>
                            {/* Invisible full copy, only measured for its number of lines. */}
                            <Text
                                style={[styles.lyrics, styles.measure]}
                                onTextLayout={(e) => setLyricsLines(e.nativeEvent.lines.length)}
                                accessibilityElementsHidden
                                importantForAccessibility="no-hide-descendants"
                            >
                                {lyrics}
                            </Text>
                            <View style={styles.lyricsActions}>
                                {lyricsLines > LYRICS_PREVIEW_LINES && (
                                    <Pressable
                                        accessibilityRole="button"
                                        onPress={() => setLyricsOpen(!lyricsOpen)}
                                        hitSlop={8}
                                    >
                                        <Text style={{ color: theme.text, fontWeight: "600" }}>
                                            {t(
                                                lyricsOpen ? "track.lyricsLess" : "track.lyricsMore"
                                            )}
                                        </Text>
                                    </Pressable>
                                )}
                                <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel={t("lyrics.fullScreen")}
                                    onPress={() =>
                                        router.push({
                                            pathname: "/lyrics/[assetId]",
                                            params: { assetId: track.assetId },
                                        })
                                    }
                                    hitSlop={8}
                                    style={styles.inline}
                                >
                                    <MaterialCommunityIcons
                                        name="arrow-expand"
                                        size={16}
                                        color={theme.text}
                                    />
                                    <Text style={{ color: theme.text, fontWeight: "600" }}>
                                        {t("lyrics.fullScreen")}
                                    </Text>
                                </Pressable>
                            </View>
                        </Card>
                    </Section>
                )}

                <Card>
                    <ListRow
                        first
                        icon="pencil-outline"
                        title={t("track.fix")}
                        onPress={edit}
                        chevron
                    />
                </Card>
            </ScrollView>

            <PopoverMenu
                visible={menuOpen}
                onClose={() => setMenuOpen(false)}
                items={[
                    {
                        icon: "tag-outline",
                        label: t("track.writeTags"),
                        onPress: () => void writeTagsWithFeedback(track, t),
                    },
                    {
                        icon: "information-outline",
                        label: t("track.fileInfo"),
                        onPress: () => setFileInfoOpen(true),
                    },
                ]}
            />

            <Sheet
                visible={fileInfoOpen}
                onClose={() => setFileInfoOpen(false)}
                title={t("track.fileInfo")}
            >
                <Card>
                    {fileInfo
                        .filter(([, v]) => !!v)
                        .map(([k, v], i) => (
                            <ListRow key={k} first={i === 0} title={k} subtitle={v} />
                        ))}
                </Card>
            </Sheet>

            <AddToPlaylistSheet
                visible={playlistOpen}
                assetIds={[track.assetId]}
                onClose={() => setPlaylistOpen(false)}
                onAdded={(name) =>
                    Alert.alert(t("common.done"), t("track.addedToPlaylist", { name }))
                }
            />
        </AppScreen>
    );
}

const styles = StyleSheet.create({
    hero: { alignItems: "center", paddingTop: 4, paddingBottom: 20 },
    heroCover: {
        elevation: 14,
        shadowOpacity: 0.45,
        shadowRadius: 24,
        shadowOffset: { width: 0, height: 14 },
        marginBottom: 20,
    },
    title: { fontSize: 24, fontWeight: "700", textAlign: "center", letterSpacing: -0.4 },
    chips: {
        flexDirection: "row",
        flexWrap: "wrap",
        justifyContent: "center",
        gap: 6,
        marginTop: 14,
    },
    factChip: {
        height: 28,
        paddingHorizontal: 11,
        borderRadius: 14,
        borderWidth: 1,
        justifyContent: "center",
    },
    actions: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 22 },
    round: {
        width: 50,
        height: 50,
        borderRadius: 25,
        alignItems: "center",
        justifyContent: "center",
    },
    hint: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44, marginBottom: 14 },
    disclosure: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44 },
    refresh: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 14 },
    tagGroup: { paddingVertical: 12 },
    tagRow: { flexDirection: "row", alignItems: "center", gap: 10, height: 28 },
    percent: { width: 38, textAlign: "right", fontSize: 12, fontVariant: ["tabular-nums"] },
    wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    lyrics: { lineHeight: 22, fontSize: 15 },
    // Same width as the visible lyrics (card padding), out of the layout and invisible.
    measure: { position: "absolute", left: 16, right: 16, top: 0, opacity: 0 },
    // Wraps with a large system font instead of cutting "full screen" off at the card's edge;
    // the full-screen link keeps to the right (marginLeft: auto).
    lyricsActions: {
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: 12,
        rowGap: 10,
    },
    inline: { flexDirection: "row", alignItems: "center", gap: 6, marginLeft: "auto" },
});
