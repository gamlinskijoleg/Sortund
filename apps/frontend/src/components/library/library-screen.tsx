import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { router, useFocusEffect } from "expo-router";
import React, { useCallback, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { AppScreen } from "../app-screen";
import {
    AppButton,
    EmptyState,
    Field,
    IconButton,
    Mosaic,
    PopoverMenu,
    ProfileButton,
    ScreenTitle,
    Sheet,
    type IconName,
    CountPill,
} from "../ui/primitives";
import { useBottomSpace } from "../music/mini-player";
import { getRecentAssetIds } from "../../data/db";
import { useT } from "../../i18n";
import { evaluateSmartPlaylist } from "../../library/smart";
import { importPlaylist } from "../../library/m3u-io";
import { useAuthStore } from "../../store/useAuthStore";
import { usePlaylistStore } from "../../store/usePlaylistStore";
import { useLibraryStore } from "../../store/useLibraryStore";
import { useAppTheme } from "../../theme/app-theme";
import { showToast } from "../../feedback/feedback-store";

function Tile({
    icon,
    title,
    subtitle,
    inverted,
    onPress,
}: {
    icon: IconName;
    title: string;
    subtitle: string;
    inverted?: boolean;
    onPress: () => void;
}) {
    const theme = useAppTheme();
    const fg = inverted ? theme.inverseText : theme.text;
    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${title}, ${subtitle}`}
            onPress={onPress}
            style={({ pressed }) => [
                styles.tile,
                {
                    backgroundColor: inverted ? theme.accent : theme.surface,
                    transform: [{ scale: pressed ? 0.97 : 1 }],
                },
            ]}
        >
            <MaterialCommunityIcons name={icon} size={26} color={fg} />
            <View>
                <Text style={[styles.tileTitle, { color: fg }]}>{title}</Text>
                <Text
                    style={{
                        color: inverted ? theme.inverseTextMuted : theme.textMuted,
                        fontSize: 13,
                    }}
                    numberOfLines={1}
                >
                    {subtitle}
                </Text>
            </View>
        </Pressable>
    );
}

/** Isolated sheet so typing a playlist name does not re-render LibraryScreen or smart playlists. */
function CreatePlaylistSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
    const t = useT();
    const [name, setName] = useState("");
    const close = () => {
        setName("");
        onClose();
    };
    return (
        <Sheet visible={visible} onClose={close} title={t("library.newPlaylist")}>
            <View style={{ gap: 14 }}>
                <Field label={t("playlist.name")} value={name} onChangeText={setName} autoFocus />
                <AppButton
                    label={t("common.create")}
                    disabled={!name.trim()}
                    onPress={() => {
                        const p = usePlaylistStore.getState().create(name);
                        close();
                        router.push({ pathname: "/playlist/[id]", params: { id: p.id } });
                    }}
                />
            </View>
        </Sheet>
    );
}

/** Favourites, recently played and playlists. */
export default function LibraryScreen() {
    const bottomSpace = useBottomSpace();
    const t = useT();
    const theme = useAppTheme();
    const tracks = useLibraryStore((s) => s.tracks);
    const allTracks = useLibraryStore((s) => s.allTracks);
    const playlists = usePlaylistStore((s) => s.playlists);
    const email = useAuthStore((s) => s.user?.email);
    const duplicateGroups = useLibraryStore((s) => s.duplicateGroups.length);
    const [menuOpen, setMenuOpen] = useState(false);
    const [createOpen, setCreateOpen] = useState(false);

    // Same source as the Favourites list, which keeps favourited hidden duplicates.
    const favourites = useMemo(() => allTracks.filter((x) => x.isFavourite).length, [allTracks]);
    const byId = useMemo(() => new Map(allTracks.map((x) => [x.assetId, x])), [allTracks]);
    const playlistRows = useMemo(
        () =>
            playlists.map((p) => ({
                playlist: p,
                items:
                    p.isSmart && p.rules
                        ? evaluateSmartPlaylist(tracks, p.rules, {
                              sortBy: p.sortBy,
                              sortDir: p.sortDir,
                              limit: p.limitCount,
                          })
                        : p.trackIds.map((id) => byId.get(id)).filter((x) => !!x),
            })),
        [playlists, tracks, byId]
    );
    const [lastPlayedId, setLastPlayedId] = useState<string | null>(null);
    useFocusEffect(
        useCallback(() => {
            try {
                setLastPlayedId(getRecentAssetIds(1)[0] ?? null);
            } catch {
                setLastPlayedId(null);
            }
        }, [])
    );
    const lastPlayed = lastPlayedId ? byId.get(lastPlayedId) : undefined;

    const onImport = async () => {
        try {
            const result = await importPlaylist(tracks);
            if (!result) return;
            showToast(
                `${result.playlist.name}: ${t("playlist.imported", { n: result.matched, m: result.missing })}`,
                "success"
            );
        } catch {
            showToast(t("playlist.importFailed"), "error");
        }
    };

    return (
        <AppScreen edges={["top"]}>
            <ScrollView
                showsVerticalScrollIndicator={false}
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: bottomSpace }}
            >
                <ScreenTitle
                    title={t("library.title")}
                    right={
                        <>
                            <IconButton
                                icon="plus"
                                size={26}
                                label={t("library.create")}
                                onPress={() => setMenuOpen(true)}
                            />
                            <ProfileButton email={email} />
                        </>
                    }
                />

                <View style={styles.tiles}>
                    <Tile
                        icon="heart"
                        inverted
                        title={t("library.favourites")}
                        subtitle={t("common.tracks", { n: favourites })}
                        onPress={() => router.push("/library/favourites")}
                    />
                    <Tile
                        icon="history"
                        title={t("library.recent")}
                        subtitle={lastPlayed?.title ?? t("library.recentNone")}
                        onPress={() => router.push("/library/recent")}
                    />
                </View>

                {/* A service list, so a thin row rather than a tile; only when there are copies. */}
                {duplicateGroups > 0 && (
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${t("duplicates.title")}, ${t("duplicates.groups", { n: duplicateGroups })}`}
                        onPress={() => router.push("/library/duplicates")}
                        style={({ pressed }) => [styles.dupRow, pressed && { opacity: 0.6 }]}
                    >
                        <MaterialCommunityIcons
                            name="content-duplicate"
                            size={18}
                            color={theme.textMuted}
                        />
                        <Text style={{ color: theme.textMuted, fontSize: 14, flex: 1 }}>
                            {t("duplicates.title")}
                        </Text>
                        <CountPill n={duplicateGroups} />
                        <MaterialCommunityIcons
                            name="chevron-right"
                            size={18}
                            color={theme.textSubtle}
                        />
                    </Pressable>
                )}

                <Text style={[styles.h2, { color: theme.text }]}>{t("library.playlists")}</Text>

                {playlists.length === 0 && (
                    <EmptyState
                        icon="playlist-music"
                        text={t("library.noPlaylists")}
                        action={
                            <AppButton
                                compact
                                icon="plus"
                                label={t("library.newPlaylist")}
                                onPress={() => setCreateOpen(true)}
                            />
                        }
                    />
                )}

                {playlistRows.map(({ playlist: p, items }) => {
                    return (
                        <Pressable
                            key={p.id}
                            accessibilityRole="button"
                            accessibilityLabel={[
                                p.name,
                                p.isSmart ? t("library.smart") : "",
                                t("common.tracks", { n: items.length }),
                            ]
                                .filter(Boolean)
                                .join(", ")}
                            onPress={() =>
                                router.push({ pathname: "/playlist/[id]", params: { id: p.id } })
                            }
                            style={({ pressed }) => [
                                styles.row,
                                pressed && { backgroundColor: theme.surface },
                            ]}
                        >
                            <Mosaic
                                uris={items.slice(0, 4).map((x) => x.artwork)}
                                size={52}
                                coverUri={p.coverUri}
                            />
                            <View style={{ flex: 1 }}>
                                <Text
                                    style={{ color: theme.text, fontSize: 15, fontWeight: "500" }}
                                    numberOfLines={1}
                                >
                                    {p.name}
                                </Text>
                                <View style={styles.sub}>
                                    {p.isSmart && (
                                        <MaterialCommunityIcons
                                            name="creation"
                                            size={13}
                                            color={theme.textSubtle}
                                            accessibilityLabel={t("library.smart")}
                                        />
                                    )}
                                    <Text style={{ color: theme.textSubtle, fontSize: 13 }}>
                                        {t("common.tracks", { n: items.length })}
                                    </Text>
                                </View>
                            </View>
                            <MaterialCommunityIcons
                                name="chevron-right"
                                size={20}
                                color={theme.textSubtle}
                            />
                        </Pressable>
                    );
                })}
            </ScrollView>

            <PopoverMenu
                visible={menuOpen}
                onClose={() => setMenuOpen(false)}
                items={[
                    {
                        icon: "playlist-plus",
                        label: t("library.newPlaylist"),
                        onPress: () => setCreateOpen(true),
                    },
                    {
                        icon: "creation",
                        label: t("library.newSmartPlaylist"),
                        onPress: () => router.push("/playlist/smart"),
                    },
                    {
                        icon: "file-import-outline",
                        label: t("library.importM3U"),
                        onPress: () => void onImport(),
                    },
                ]}
            />

            <CreatePlaylistSheet visible={createOpen} onClose={() => setCreateOpen(false)} />
        </AppScreen>
    );
}

const styles = StyleSheet.create({
    tiles: { flexDirection: "row", gap: 10, marginTop: 14 },
    dupRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        marginTop: 8,
        minHeight: 44,
        paddingHorizontal: 4,
    },
    tile: { flex: 1, height: 116, borderRadius: 16, padding: 14, justifyContent: "space-between" },
    tileTitle: { fontWeight: "700", fontSize: 16 },
    h2: { fontSize: 20, fontWeight: "700", marginTop: 28, marginBottom: 6 },
    row: {
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingVertical: 8,
        paddingHorizontal: 8,
        marginHorizontal: -8,
        borderRadius: 12,
    },
    sub: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 3 },
});
