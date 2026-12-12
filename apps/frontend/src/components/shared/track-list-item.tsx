import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { useAudioPlayerStatus, type AudioPlayer } from "expo-audio";
import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import type { MusicTrack } from "../../data/types";
import { useT } from "../../i18n";
import { artistLabel, formatDuration } from "../../library/track-utils";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useAppTheme } from "../../theme/app-theme";
import { useCoveredByPlayer } from "../music/player-surface";
import { Cover, Equalizer, IconButton } from "../ui/primitives";

export const TRACK_ROW_HEIGHT = 64;

/**
 * "Now playing" mark drawn over the cover, driven by the real player state (also paused from
 * the notification or headset). Keeping it off the title line leaves the title untouched.
 */
function PlayingOverlay({ player }: { player: AudioPlayer }) {
    const theme = useAppTheme();
    const { playing } = useAudioPlayerStatus(player);
    // Under the opened full player the row is not visible: the loop would only burn the battery.
    const covered = useCoveredByPlayer();
    return (
        <View style={[styles.coverOverlay, { backgroundColor: theme.coverScrim }]}>
            <Equalizer paused={!playing || covered} color={theme.onScrim} />
        </View>
    );
}

/** Small analysis-status icon in the subtitle line; finished and new tracks show nothing. */
function StatusIcon({ track }: { track: MusicTrack }) {
    const theme = useAppTheme();
    const t = useT();
    const status = track.analysisStatus;
    if (status === "processing")
        return (
            <ActivityIndicator
                size={12}
                color={theme.textMuted}
                accessibilityLabel={t("ai.status.processing")}
            />
        );
    if (status === "queued")
        return (
            <MaterialCommunityIcons
                name="clock-outline"
                size={13}
                color={theme.textMuted}
                accessibilityLabel={t("ai.status.queued")}
            />
        );
    if (status === "failed")
        return (
            <MaterialCommunityIcons
                name="alert-outline"
                size={13}
                color={theme.text}
                accessibilityLabel={t("ai.status.failed")}
            />
        );
    return null;
}

export const TrackListItem = React.memo(
    ({
        track,
        onPress,
        onLongPress,
        trailingActionSlot,
        leadingSlot,
        subtitle,
        selected,
        showDuration = true,
        showStatus = true,
        onMore,
    }: {
        track: MusicTrack;
        onPress?: () => void;
        onLongPress?: () => void;
        trailingActionSlot?: React.ReactNode;
        leadingSlot?: React.ReactNode;
        subtitle?: string;
        selected?: boolean;
        showDuration?: boolean;
        /** Analysis-status icon in the subtitle line (off where the screen shows status itself). */
        showStatus?: boolean;
        /** Adds a "more" button that opens the track card. */
        /** Opens the row's "⋮" menu; gets the tap's pageY to anchor it. */
        onMore?: (anchorY: number) => void;
    }) => {
        const theme = useAppTheme();
        const t = useT();
        const isCurrent = usePlayerStore((s) => s.activeTrack?.assetId === track.assetId);
        const player = usePlayerStore((s) => s.playerInstance);
        const label = [track.title, subtitle ?? artistLabel(track, t)];
        if (isCurrent) label.push(t("player.nowPlaying"));

        return (
            <Pressable
                onPress={onPress}
                onLongPress={onLongPress}
                delayLongPress={350}
                accessibilityRole="button"
                accessibilityState={{ selected: !!selected }}
                accessibilityLabel={label.join(", ")}
                style={({ pressed }) => [
                    styles.row,
                    // The "⋮" button brings its own inset; without it the duration needs the margin.
                    { paddingRight: onMore ? 8 : 16 },
                    { backgroundColor: pressed || selected ? theme.surface : "transparent" },
                ]}
            >
                {leadingSlot}
                <View>
                    <Cover uri={track.artwork} size={48} />
                    {isCurrent && player && <PlayingOverlay player={player} />}
                </View>

                <View style={{ flex: 1 }}>
                    <Text style={[styles.title, { color: theme.text }]} numberOfLines={1}>
                        {track.title}
                    </Text>
                    <View style={styles.subLine}>
                        {showStatus && <StatusIcon track={track} />}
                        <Text
                            style={[styles.subtitle, { color: theme.textSubtle }]}
                            numberOfLines={1}
                        >
                            {subtitle ?? artistLabel(track, t)}
                        </Text>
                    </View>
                </View>

                {showDuration && !trailingActionSlot && track.duration > 0 && (
                    <Text style={[styles.duration, { color: theme.textSubtle }]}>
                        {formatDuration(track.duration)}
                    </Text>
                )}
                {trailingActionSlot}
                {onMore && (
                    <IconButton
                        icon="dots-vertical"
                        size={20}
                        color={theme.textSubtle}
                        label={t("track.more")}
                        onPress={(e) => onMore(e.nativeEvent.pageY)}
                    />
                )}
            </Pressable>
        );
    }
);

TrackListItem.displayName = "TrackListItem";

const styles = StyleSheet.create({
    row: {
        flexDirection: "row",
        alignItems: "center",
        height: TRACK_ROW_HEIGHT,
        paddingLeft: 16,
        gap: 12,
    },
    coverOverlay: {
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        borderRadius: 6,
        alignItems: "center",
        justifyContent: "center",
    },
    subLine: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 3 },
    title: { fontSize: 15, fontWeight: "500", flexShrink: 1 },
    subtitle: { fontSize: 13, flexShrink: 1 },
    duration: { fontSize: 13, fontVariant: ["tabular-nums"], paddingLeft: 8 },
});
