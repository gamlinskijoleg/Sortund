import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import React, { useMemo, useState } from "react";
import {
    ActivityIndicator,
    FlatList,
    Pressable,
    StyleSheet,
    Text,
    TextInput,
    View,
} from "react-native";
import { AppScreen } from "../app-screen";
import { useMusicLibrary } from "../../data/music";
import { useT } from "../../i18n";
import {
    activeFilterCount,
    applyFilters,
    collectFacets,
    emptyFilters,
    searchTracks,
    sortTracks,
    type LibraryFilters,
} from "../../library/filters";
import { useAuthStore } from "../../store/useAuthStore";
import { useLibraryStore } from "../../store/useLibraryStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useDebouncedValue } from "../../hooks/use-debounced-value";
import { useAppTheme } from "../../theme/app-theme";
import { TRACK_ROW_HEIGHT, TrackListItem } from "../shared/track-list-item";
import { FilterSheet } from "../library/filter-sheet";
import { CountBadge, EmptyState, IconButton, ProfileButton, ScreenTitle } from "../ui/primitives";
import { PlayRow } from "../shared/play-row";
import { useBottomSpace } from "./mini-player";
import { playQueue } from "../../player/play-queue";
import { openPlayer, openTrack } from "../../navigation/routes";
import { useTrackMenu } from "../shared/track-menu";
import { LibraryAccessBanner, LibraryEmptyState, useRecheckAccessOnResume } from "./library-status";

/** Library browser: search, filters and sorting run locally and work offline. */
export default function MusicHomeScreen() {
    const bottomSpace = useBottomSpace();
    useMusicLibrary();
    useRecheckAccessOnResume();
    const theme = useAppTheme();
    const t = useT();
    const trackMenu = useTrackMenu();
    const tracks = useLibraryStore((s) => s.tracks);
    const isLoading = useLibraryStore((s) => s.isLoading);
    const email = useAuthStore((s) => s.user?.email);

    const [query, setQuery] = useState("");
    const [debouncedQuery] = useDebouncedValue(query, 200);
    const [filters, setFilters] = useState<LibraryFilters>(emptyFilters);
    const sortKey = useSettingsStore((s) => s.sortKey);
    const sortDir = useSettingsStore((s) => s.sortDir);
    const setSort = useSettingsStore((s) => s.setSort);
    const [filtersOpen, setFiltersOpen] = useState(false);

    const facets = useMemo(() => collectFacets(tracks), [tracks]);
    const searched = useMemo(() => searchTracks(tracks, debouncedQuery), [tracks, debouncedQuery]);
    const visible = useMemo(
        () => sortTracks(applyFilters(searched, filters), sortKey, sortDir),
        [searched, filters, sortKey, sortDir]
    );
    const filterCount = activeFilterCount(filters);
    const sortChanged = sortKey !== "addedAt" || sortDir !== "desc";

    const header = (
        <View style={{ paddingHorizontal: 16, gap: 14, paddingBottom: 8 }}>
            <ScreenTitle title={t("nav.music")} right={<ProfileButton email={email} />} />

            <View style={styles.searchRow}>
                <View style={[styles.search, { backgroundColor: theme.surface }]}>
                    <MaterialCommunityIcons name="magnify" size={20} color={theme.textSubtle} />
                    <TextInput
                        value={query}
                        onChangeText={setQuery}
                        placeholder={t("home.searchPlaceholder")}
                        placeholderTextColor={theme.textPlaceholder}
                        style={[styles.searchInput, { color: theme.text }]}
                        returnKeyType="search"
                        accessibilityLabel={t("home.search")}
                    />
                    {!!query && (
                        <IconButton
                            icon="close-circle"
                            size={18}
                            label={t("common.clear")}
                            onPress={() => setQuery("")}
                            color={theme.textSubtle}
                            style={{ width: 36, height: 36 }}
                        />
                    )}
                </View>
                {/* Filters and sorting live in one sheet; the badge says something is set. */}
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                        filterCount ? `${t("home.filters")}, ${filterCount}` : t("home.filters")
                    }
                    onPress={() => setFiltersOpen(true)}
                    style={({ pressed }) => [
                        styles.filterBtn,
                        { backgroundColor: theme.surface },
                        pressed && { transform: [{ scale: 0.94 }] },
                    ]}
                >
                    <MaterialCommunityIcons name="tune-variant" size={22} color={theme.text} />
                    {filterCount > 0 ? (
                        <View style={styles.badge}>
                            <CountBadge n={filterCount} />
                        </View>
                    ) : (
                        sortChanged && (
                            <View style={[styles.dot, { backgroundColor: theme.text }]} />
                        )
                    )}
                </Pressable>
            </View>

            {tracks.length > 0 && <LibraryAccessBanner />}

            <PlayRow
                info={t("common.tracks", { n: visible.length })}
                disabled={!visible.length}
                onShuffle={() => playQueue(visible, 0, true)}
                onPlay={() => playQueue(visible, 0, false)}
            />
        </View>
    );

    return (
        <AppScreen edges={["top"]}>
            <FlatList
                showsVerticalScrollIndicator={false}
                showsHorizontalScrollIndicator={false}
                data={visible}
                keyExtractor={(item) => item.assetId}
                ListHeaderComponent={header}
                renderItem={({ item, index }) => (
                    <TrackListItem
                        track={item}
                        onPress={() => {
                            playQueue(visible, index);
                            openPlayer();
                        }}
                        onLongPress={() => openTrack(item.assetId)}
                        onMore={(y) => trackMenu.open(item, y)}
                    />
                )}
                getItemLayout={(_, index) => ({
                    length: TRACK_ROW_HEIGHT,
                    offset: TRACK_ROW_HEIGHT * index,
                    index,
                })}
                ListEmptyComponent={
                    isLoading ? (
                        <View style={{ padding: 48, alignItems: "center", gap: 14 }}>
                            <ActivityIndicator color={theme.text} />
                            <Text style={{ color: theme.textMuted }}>{t("home.loading")}</Text>
                        </View>
                    ) : tracks.length ? (
                        <EmptyState icon="magnify" text={t("home.noResults")} />
                    ) : (
                        <LibraryEmptyState />
                    )
                }
                contentContainerStyle={{ paddingBottom: bottomSpace }}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                removeClippedSubviews
                maxToRenderPerBatch={12}
                windowSize={7}
            />

            <FilterSheet
                key={filtersOpen ? "open" : "closed"}
                visible={filtersOpen}
                facets={facets}
                value={filters}
                onClose={() => setFiltersOpen(false)}
                onApply={(f, key, dir) => {
                    setFilters(f);
                    setSort(key, dir);
                    setFiltersOpen(false);
                }}
                countFor={(f) => applyFilters(searched, f).length}
                sortKey={sortKey}
                sortDir={sortDir}
            />
            {trackMenu.menu}
        </AppScreen>
    );
}

const styles = StyleSheet.create({
    searchRow: { flexDirection: "row", alignItems: "center", gap: 8 },
    search: {
        flex: 1,
        flexDirection: "row",
        alignItems: "center",
        borderRadius: 12,
        paddingLeft: 14,
        paddingRight: 4,
        height: 46,
        gap: 10,
    },
    searchInput: { flex: 1, fontSize: 15, height: 46 },
    filterBtn: {
        width: 46,
        height: 46,
        borderRadius: 23,
        alignItems: "center",
        justifyContent: "center",
    },
    dot: { position: "absolute", top: 10, right: 10, width: 7, height: 7, borderRadius: 4 },
    badge: { position: "absolute", top: -2, right: -2 },
});
