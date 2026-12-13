import { useAudioPlayerStatus, type AudioPlayer } from "expo-audio";
import { useLocalSearchParams } from "expo-router";
import React, { useEffect, useMemo, useRef } from "react";
import { FlatList, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { AppScreen } from "../app-screen";
import { AppButton, EmptyState, TopBar } from "../ui/primitives";
import { getLyrics, getSyncedLyrics } from "../../data/db";
import { useT } from "../../i18n";
import { activeLineIndex, parseLrc, type LrcLine } from "../../library/lrc";
import { artistLabel } from "../../library/track-utils";
import { playQueue } from "../../player/play-queue";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useLibraryStore } from "../../store/useLibraryStore";
import { useAppTheme } from "../../theme/app-theme";

/** After the user scrolls by hand, the view stops following the song for a moment. */
const MANUAL_SCROLL_PAUSE_MS = 3500;

function LineText({ text, active, past }: { text: string; active: boolean; past: boolean }) {
    const theme = useAppTheme();
    return (
        <Text
            style={[
                styles.line,
                {
                    color: active ? theme.text : past ? theme.textSubtle : theme.textMuted,
                    fontWeight: active ? "800" : "600",
                    opacity: active ? 1 : 0.75,
                },
            ]}
        >
            {text || "♪"}
        </Text>
    );
}

/** Synced lines that follow the player; tapping a line seeks there. */
function FollowingLyrics({ lines, player }: { lines: LrcLine[]; player: AudioPlayer }) {
    const { currentTime } = useAudioPlayerStatus(player);
    const active = activeLineIndex(lines, currentTime * 1000);
    return (
        <SyncedList
            lines={lines}
            active={active}
            onSeek={(ms) => void player.seekTo(ms / 1000).catch(() => undefined)}
        />
    );
}

function SyncedList({
    lines,
    active,
    onSeek,
}: {
    lines: LrcLine[];
    active: number;
    onSeek?: (ms: number) => void;
}) {
    const list = useRef<FlatList<LrcLine>>(null);
    const manualUntil = useRef(0);

    useEffect(() => {
        if (active < 0 || Date.now() < manualUntil.current) return;
        list.current?.scrollToIndex({ index: active, viewPosition: 0.35, animated: true });
    }, [active]);

    return (
        <FlatList
            ref={list}
            data={lines}
            keyExtractor={(_, i) => String(i)}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.listContent}
            onScrollBeginDrag={() => {
                manualUntil.current = Date.now() + MANUAL_SCROLL_PAUSE_MS;
            }}
            onScrollToIndexFailed={({ index, averageItemLength }) =>
                list.current?.scrollToOffset({ offset: index * averageItemLength, animated: true })
            }
            renderItem={({ item, index }) => (
                <Pressable
                    accessibilityRole={onSeek ? "button" : "text"}
                    disabled={!onSeek}
                    onPress={() => {
                        manualUntil.current = 0;
                        onSeek?.(item.timeMs);
                    }}
                >
                    <LineText text={item.text} active={index === active} past={index < active} />
                </Pressable>
            )}
        />
    );
}

/** Full-screen lyrics; time-synced ones highlight and scroll with the song. */
export default function LyricsScreen() {
    const { assetId } = useLocalSearchParams<{ assetId: string }>();
    const t = useT();
    const theme = useAppTheme();
    const track = useLibraryStore((s) => s.allTracks.find((x) => x.assetId === assetId));
    const isCurrent = usePlayerStore((s) => s.activeTrack?.assetId === assetId);
    const player = usePlayerStore((s) => s.playerInstance);

    const synced = useMemo(() => (track ? parseLrc(getSyncedLyrics(track)) : []), [track]);
    const plain = useMemo(() => (track ? getLyrics(track) : undefined), [track]);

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

    return (
        <AppScreen>
            <View style={{ paddingHorizontal: 8 }}>
                <TopBar title={track.title} />
            </View>
            <Text style={[styles.artist, { color: theme.textMuted }]} numberOfLines={1}>
                {artistLabel(track, t)}
            </Text>

            {synced.length > 0 && !isCurrent && (
                <View style={styles.hint}>
                    <Text style={{ color: theme.textSubtle, fontSize: 13, flex: 1 }}>
                        {t("lyrics.playToFollow")}
                    </Text>
                    <AppButton
                        compact
                        icon="play"
                        label={t("track.play")}
                        onPress={() => playQueue([track], 0)}
                    />
                </View>
            )}

            {synced.length > 0 ? (
                isCurrent && player ? (
                    <FollowingLyrics lines={synced} player={player} />
                ) : (
                    <SyncedList lines={synced} active={-1} />
                )
            ) : plain ? (
                <ScrollView
                    showsVerticalScrollIndicator={false}
                    contentContainerStyle={styles.listContent}
                >
                    {track.lyricsSource === "whisper" && (
                        <Text style={{ color: theme.textSubtle, fontSize: 13, marginBottom: 12 }}>
                            {t("track.lyricsFragment")}
                        </Text>
                    )}
                    <Text style={[styles.plain, { color: theme.text }]}>{plain}</Text>
                </ScrollView>
            ) : (
                <EmptyState icon="text-box-remove-outline" text={t("lyrics.none")} />
            )}
        </AppScreen>
    );
}

const styles = StyleSheet.create({
    artist: { fontSize: 15, paddingHorizontal: 20, marginTop: -6, marginBottom: 6 },
    hint: {
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 20,
        paddingVertical: 8,
    },
    listContent: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 240 },
    line: { fontSize: 24, lineHeight: 32, paddingVertical: 8, letterSpacing: -0.3 },
    plain: { fontSize: 18, lineHeight: 28 },
});
