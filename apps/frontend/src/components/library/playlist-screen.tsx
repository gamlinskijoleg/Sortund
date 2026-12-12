import { router, useLocalSearchParams } from "expo-router";
import React, { useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { AppScreen } from "../app-screen";
import { TrackListItem } from "../shared/track-list-item";
import { PlayRow } from "../shared/play-row";
import {
    AppButton,
    EmptyState,
    Field,
    IconButton,
    Mosaic,
    PopoverMenu,
    Sheet,
    TopBar,
    type MenuItem,
} from "../ui/primitives";
import { useBottomSpace } from "../music/mini-player";
import { openPlayer, openTrack } from "../../navigation/routes";
import { playQueue } from "../../player/play-queue";
import { useListeningTime, useT } from "../../i18n";
import { evaluateSmartPlaylist } from "../../library/smart";
import { exportPlaylist } from "../../library/m3u-io";
import { deleteUnusedCovers, pickPlaylistCover } from "../../library/playlist-cover";
import { log } from "../../utils/logger";
import type { MusicTrack, Playlist } from "../../data/types";
import { usePlaylistStore } from "../../store/usePlaylistStore";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useAppTheme } from "../../theme/app-theme";
import { showToast, showDialog } from "../../feedback/feedback-store";

/** Cover and name, then the track count / total time with shuffle and play. */
export function CollectionHeader({
    kicker,
    title,
    tracks,
    coverUri,
    onCoverPress,
}: {
    kicker: string;
    title: string;
    tracks: MusicTrack[];
    /** Custom cover shown instead of the mosaic of the first tracks. */
    coverUri?: string;
    /** Makes the cover a button (changing a playlist's cover). */
    onCoverPress?: () => void;
}) {
    const t = useT();
    const theme = useAppTheme();
    const formatListeningTime = useListeningTime();
    const totalMs = tracks.reduce((sum, x) => sum + (x.duration || 0), 0);
    return (
        <View style={{ paddingHorizontal: 16, paddingBottom: 10 }}>
            <View style={styles.hero}>
                <Pressable
                    disabled={!onCoverPress}
                    onPress={onCoverPress}
                    accessibilityRole={onCoverPress ? "button" : undefined}
                    accessibilityLabel={onCoverPress ? t("playlist.changeCover") : undefined}
                    style={({ pressed }) => [
                        styles.heroCover,
                        { shadowColor: theme.shadow, opacity: pressed ? 0.8 : 1 },
                    ]}
                >
                    <Mosaic
                        uris={tracks.slice(0, 4).map((x) => x.artwork)}
                        size={132}
                        radius={12}
                        coverUri={coverUri}
                    />
                </Pressable>
                <View style={{ flex: 1, paddingBottom: 4 }}>
                    <Text style={[styles.kicker, { color: theme.textSubtle }]}>{kicker}</Text>
                    <Text
                        accessibilityRole="header"
                        style={[styles.title, { color: theme.text }]}
                        numberOfLines={3}
                    >
                        {title}
                    </Text>
                </View>
            </View>
            <View style={{ marginTop: 16 }}>
                <PlayRow
                    info={t("common.tracks", { n: tracks.length })}
                    detail={totalMs > 0 ? formatListeningTime(totalMs) : undefined}
                    disabled={!tracks.length}
                    onShuffle={() => playQueue(tracks, 0, true)}
                    onPlay={() => playQueue(tracks, 0, false)}
                />
            </View>
        </View>
    );
}

/** Playlist details: play, reorder, remove tracks, rename, delete, export. */
export default function PlaylistScreen() {
    const bottomSpace = useBottomSpace();
    const { id } = useLocalSearchParams<{ id: string }>();
    const t = useT();
    const theme = useAppTheme();
    const stored = usePlaylistStore((s) => s.playlists.find((p) => p.id === id));
    // Kept when the playlist is deleted: the screen keeps showing it while it fades out on the
    // way back, instead of flashing "not found".
    const [deleted, setDeleted] = useState<Playlist | null>(null);
    const playlist = stored ?? deleted ?? undefined;
    const library = usePlayerStore((s) => s.libraryTracks);
    const allTracks = usePlayerStore((s) => s.allTracks);
    const [renameOpen, setRenameOpen] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const [editing, setEditing] = useState(false);
    const [name, setName] = useState(playlist?.name ?? "");

    const tracks = useMemo(() => {
        if (!playlist) return [];
        if (playlist.isSmart && playlist.rules) {
            // Smart playlists are evaluated live, so they follow library changes automatically.
            return evaluateSmartPlaylist(library, playlist.rules, {
                sortBy: playlist.sortBy,
                sortDir: playlist.sortDir,
                limit: playlist.limitCount,
            });
        }
        const byId = new Map(allTracks.map((x) => [x.assetId, x]));
        return playlist.trackIds.map((tid) => byId.get(tid)).filter((x) => !!x);
    }, [playlist, library, allTracks]);

    if (!playlist)
        return (
            <AppScreen>
                <View style={{ paddingHorizontal: 8 }}>
                    <TopBar />
                </View>
                <EmptyState icon="playlist-remove" text={t("playlist.notFound")} />
            </AppScreen>
        );

    const store = usePlaylistStore.getState();
    const confirmDelete = () =>
        showDialog({
            title: t("common.delete"),
            message: t("playlist.deleteConfirm", { name: playlist.name }),
            buttons: [
                { label: t("common.cancel"), style: "cancel" },
                {
                    label: t("common.delete"),
                    style: "destructive",
                    onPress: () => {
                        setDeleted(playlist);
                        router.back();
                        store.remove(playlist.id);
                    },
                },
            ],
        });

    const changeCover = async () => {
        try {
            const uri = await pickPlaylistCover(playlist.id);
            if (!uri) return;
            store.setCover(playlist.id, uri);
        } catch (error) {
            log.warn("Failed to set the playlist cover", error);
            showToast(t("playlist.coverFailed"), "error");
        }
        deleteUnusedCovers(usePlaylistStore.getState().playlists.map((p) => p.coverUri));
    };
    const resetCover = () => {
        store.setCover(playlist.id, null);
        deleteUnusedCovers(usePlaylistStore.getState().playlists.map((p) => p.coverUri));
    };

    const menu: MenuItem[] = [
        {
            icon: "pencil-outline",
            label: t("common.rename"),
            onPress: () => {
                setName(playlist.name);
                setRenameOpen(true);
            },
        },
        {
            icon: "image-edit-outline",
            label: t("playlist.changeCover"),
            onPress: () => void changeCover(),
        },
        ...(playlist.coverUri
            ? [
                  {
                      icon: "image-remove" as const,
                      label: t("playlist.resetCover"),
                      onPress: resetCover,
                  },
              ]
            : []),
        ...(playlist.isSmart
            ? [
                  {
                      icon: "creation" as const,
                      label: t("playlist.editRules"),
                      onPress: () =>
                          router.push({ pathname: "/playlist/smart", params: { id: playlist.id } }),
                  },
              ]
            : []),
        ...(tracks.length
            ? [
                  {
                      icon: "export-variant" as const,
                      label: t("playlist.export"),
                      onPress: () => void exportPlaylist(playlist, tracks),
                  },
              ]
            : []),
        { icon: "delete-outline", label: t("playlist.delete"), onPress: confirmDelete },
    ];

    return (
        <AppScreen>
            <View style={{ paddingHorizontal: 8 }}>
                <TopBar
                    right={
                        <>
                            {!playlist.isSmart && tracks.length > 0 && (
                                <IconButton
                                    icon={editing ? "check" : "playlist-edit"}
                                    label={t(editing ? "common.done" : "playlist.edit")}
                                    active={editing}
                                    onPress={() => setEditing(!editing)}
                                />
                            )}
                            <IconButton
                                icon="dots-horizontal"
                                label={t("track.more")}
                                onPress={() => setMenuOpen(true)}
                            />
                        </>
                    }
                />
            </View>
            <FlatList
                showsVerticalScrollIndicator={false}
                showsHorizontalScrollIndicator={false}
                data={tracks}
                keyExtractor={(x) => x.assetId}
                ListHeaderComponent={
                    <>
                        <CollectionHeader
                            kicker={t(
                                playlist.isSmart ? "library.smartPlaylist" : "library.playlist"
                            )}
                            title={playlist.name}
                            tracks={tracks}
                            coverUri={playlist.coverUri}
                            onCoverPress={() => void changeCover()}
                        />
                        {editing && (
                            <Text
                                style={{
                                    color: theme.textSubtle,
                                    fontSize: 12,
                                    paddingHorizontal: 16,
                                    paddingBottom: 4,
                                }}
                            >
                                {t("playlist.reorderHint")}
                            </Text>
                        )}
                    </>
                }
                renderItem={({ item, index }) => (
                    <TrackListItem
                        track={item}
                        showDuration={!editing}
                        onPress={() => {
                            if (editing) return;
                            playQueue(tracks, index);
                            openPlayer();
                        }}
                        onLongPress={() => openTrack(item.assetId)}
                        leadingSlot={
                            editing ? (
                                <Animated.View entering={FadeIn} exiting={FadeOut}>
                                    <IconButton
                                        icon="minus-circle-outline"
                                        size={22}
                                        label={t("common.remove")}
                                        onPress={() => store.removeTrack(playlist.id, item.assetId)}
                                        style={{ width: 32, marginLeft: -8 }}
                                    />
                                </Animated.View>
                            ) : undefined
                        }
                        trailingActionSlot={
                            editing ? (
                                <Animated.View
                                    entering={FadeIn}
                                    exiting={FadeOut}
                                    style={{ flexDirection: "row" }}
                                >
                                    <IconButton
                                        icon="chevron-up"
                                        size={22}
                                        label={t("playlist.moveUp")}
                                        disabled={index === 0}
                                        color={theme.textMuted}
                                        onPress={() => store.move(playlist.id, index, index - 1)}
                                    />
                                    <IconButton
                                        icon="chevron-down"
                                        size={22}
                                        label={t("playlist.moveDown")}
                                        disabled={index === tracks.length - 1}
                                        color={theme.textMuted}
                                        onPress={() => store.move(playlist.id, index, index + 1)}
                                    />
                                </Animated.View>
                            ) : undefined
                        }
                    />
                )}
                ListEmptyComponent={<EmptyState icon="playlist-music" text={t("playlist.empty")} />}
                contentContainerStyle={{ paddingBottom: bottomSpace }}
            />

            <PopoverMenu visible={menuOpen} onClose={() => setMenuOpen(false)} items={menu} />

            <Sheet
                visible={renameOpen}
                onClose={() => setRenameOpen(false)}
                title={t("common.rename")}
            >
                <View style={{ gap: 14 }}>
                    <Field
                        label={t("playlist.name")}
                        value={name}
                        onChangeText={setName}
                        autoFocus
                    />
                    <AppButton
                        label={t("common.save")}
                        disabled={!name.trim()}
                        onPress={() => {
                            store.update(playlist.id, { name: name.trim() });
                            setRenameOpen(false);
                        }}
                    />
                </View>
            </Sheet>
        </AppScreen>
    );
}

const styles = StyleSheet.create({
    hero: { flexDirection: "row", alignItems: "flex-end", gap: 16 },
    heroCover: {
        elevation: 12,
        shadowOpacity: 0.4,
        shadowRadius: 20,
        shadowOffset: { width: 0, height: 10 },
        borderRadius: 12,
    },
    kicker: { fontSize: 12, letterSpacing: 0.6, textTransform: "uppercase" },
    title: { fontSize: 26, fontWeight: "800", letterSpacing: -0.5, marginTop: 4 },
});
