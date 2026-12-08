import { MaterialCommunityIcons } from "@expo/vector-icons";
import { router } from "expo-router";
import React, { useMemo, useState } from "react";
import {
    ActivityIndicator,
    FlatList,
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    TextInput,
    View,
} from "react-native";
import { AppScreen } from "../app-screen";
import { useMusicLibrary } from "../../data/music";
import type { SortDir, SortKey } from "../../data/types";
import { useT, useValueLabel } from "../../i18n";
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
import { usePlayerStore } from "../../store/usePlayerStore";
import { useDebouncedValue } from "../../hooks/use-debounced-value";
import { useAppTheme } from "../../theme/app-theme";
import { TRACK_ROW_HEIGHT, TrackListItem } from "../shared/track-list-item";
import { FilterSheet } from "../library/filter-sheet";
import { Chip, EmptyState, IconButton, ProfileButton, ScreenTitle } from "../ui/primitives";
import { PlayRow } from "../shared/play-row";
import { useBottomSpace } from "./mini-player";
import { playQueue } from "../../player/play-queue";
import { openTrack } from "../../navigation/routes";
import { useTrackMenu } from "../shared/track-menu";

/** Library browser: search, filters and sorting run locally and work offline (REQ 35–37). */
export default function MusicHomeScreen() {
    const bottomSpace = useBottomSpace();
    useMusicLibrary();
    const theme = useAppTheme();
    const t = useT();
    const trackMenu = useTrackMenu();
    const label = useValueLabel();
    const tracks = usePlayerStore((s) => s.libraryTracks);
    const isLoading = usePlayerStore((s) => s.isLibraryLoading);
    const email = useAuthStore((s) => s.user?.email);

    const [query, setQuery] = useState("");
    const [debouncedQuery] = useDebouncedValue(query, 200);
    const [filters, setFilters] = useState<LibraryFilters>(emptyFilters);
    const [sortKey, setSortKey] = useState<SortKey>("title");
    const [sortDir, setSortDir] = useState<SortDir>("asc");
    const [filtersOpen, setFiltersOpen] = useState(false);

    const facets = useMemo(() => collectFacets(tracks), [tracks]);
    const searched = useMemo(() => searchTracks(tracks, debouncedQuery), [tracks, debouncedQuery]);
    const visible = useMemo(
        () => sortTracks(applyFilters(searched, filters), sortKey, sortDir),
        [searched, filters, sortKey, sortDir]
    );
    const filterCount = activeFilterCount(filters);
    const sortChanged = sortKey !== "title" || sortDir !== "asc";

    const without = <K extends keyof LibraryFilters>(key: K, value: string) =>
        setFilters({
            ...filters,
            [key]: (filters[key] as string[]).filter((x) => x !== value),
        });
    const range = (from?: number, to?: number, suffix = "") =>
        from != null && to != null
            ? `${from} ${t("filters.to")} ${to}${suffix}`
            : from != null
              ? `${t("filters.from")} ${from}${suffix}`
              : `${t("filters.to")} ${to}${suffix}`;

    const activeChips: { key: string; text: string; remove: () => void }[] = [
        ...filters.genres.map((g) => ({
            key: `g${g}`,
            text: g,
            remove: () => without("genres", g),
        })),
        ...filters.moods.map((m) => ({
            key: `m${m}`,
            text: label(m),
            remove: () => without("moods", m),
        })),
        ...filters.languages.map((l) => ({
            key: `l${l}`,
            text: label(l),
            remove: () => without("languages", l),
        })),
        ...filters.themes.map((th) => ({
            key: `t${th}`,
            text: label(th),
            remove: () => without("themes", th),
        })),
        ...filters.keys.map((k) => ({ key: `k${k}`, text: k, remove: () => without("keys", k) })),
        ...(filters.yearFrom != null || filters.yearTo != null
            ? [
                  {
                      key: "year",
                      text: range(filters.yearFrom, filters.yearTo),
                      remove: () =>
                          setFilters({ ...filters, yearFrom: undefined, yearTo: undefined }),
                  },
              ]
            : []),
        ...(filters.bpmFrom != null || filters.bpmTo != null
            ? [
                  {
                      key: "bpm",
                      text: range(filters.bpmFrom, filters.bpmTo, " BPM"),
                      remove: () =>
                          setFilters({ ...filters, bpmFrom: undefined, bpmTo: undefined }),
                  },
              ]
            : []),
    ];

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
                        { backgroundColor: filterCount ? theme.accent : theme.surface },
                        pressed && { transform: [{ scale: 0.94 }] },
                    ]}
                >
                    <MaterialCommunityIcons
                        name="tune-variant"
                        size={22}
                        color={filterCount ? theme.inverseText : theme.text}
                    />
                    {filterCount === 0 && sortChanged && (
                        <View style={[styles.dot, { backgroundColor: theme.text }]} />
                    )}
                </Pressable>
            </View>

            {activeChips.length > 0 && (
                <ScrollView
                    showsVerticalScrollIndicator={false}
                    showsHorizontalScrollIndicator={false}
                    horizontal
                    style={{ marginHorizontal: -16 }}
                    contentContainerStyle={{ paddingHorizontal: 16, gap: 8 }}
                >
                    {activeChips.map((c) => (
                        <Chip key={c.key} label={c.text} onRemove={c.remove} />
                    ))}
                </ScrollView>
            )}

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
                            router.push({ pathname: "/listen", params: { assetId: item.assetId } });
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
                    ) : (
                        <EmptyState
                            icon={tracks.length ? "magnify" : "music-off"}
                            text={tracks.length ? t("home.noResults") : t("home.empty")}
                        />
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
                onApply={(f) => {
                    setFilters(f);
                    setFiltersOpen(false);
                }}
                countFor={(f) => applyFilters(searched, f).length}
                sortKey={sortKey}
                sortDir={sortDir}
                onSortChange={(key, dir) => {
                    setSortKey(key);
                    setSortDir(dir);
                }}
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
});
