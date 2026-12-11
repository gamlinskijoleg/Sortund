import { MaterialCommunityIcons } from "@expo/vector-icons";
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import Animated, { FadeIn, FadeOut, LinearTransition } from "react-native-reanimated";
import { SORT_KEYS, type SortDir, type SortKey } from "../../data/types";
import { useT, useValueLabel } from "../../i18n";
import {
    activeFilterCount,
    emptyFilters,
    type Facet,
    type Facets,
    type LibraryFilters,
} from "../../library/filters";
import { useAppTheme } from "../../theme/app-theme";
import { AppButton, Chip, IconButton, SectionLabel, Sheet } from "../ui/primitives";

/** One facet as a heading and a row of chips, always open (no card, no "any" label). */
function ChipGroup({
    title,
    facets,
    selected,
    onChange,
    translate,
}: {
    title: string;
    facets: Facet[];
    selected: string[];
    onChange: (values: string[]) => void;
    translate?: (v: string) => string;
}) {
    if (facets.length === 0) return null;
    const show = (v: string) => (translate ? translate(v) : v);
    return (
        <View style={styles.group}>
            <SectionLabel>{title}</SectionLabel>
            <View style={styles.wrap}>
                {facets.map((f) => {
                    const active = selected.includes(f.value);
                    return (
                        <Chip
                            key={f.value}
                            label={show(f.value)}
                            selected={active}
                            onPress={() =>
                                onChange(
                                    active
                                        ? selected.filter((s) => s !== f.value)
                                        : [...selected, f.value]
                                )
                            }
                        />
                    );
                })}
            </View>
        </View>
    );
}

function RangeInputs({
    title,
    from,
    to,
    placeholder,
    onChange,
}: {
    title: string;
    from?: number;
    to?: number;
    placeholder: { min?: number; max?: number };
    onChange: (from?: number, to?: number) => void;
}) {
    const t = useT();
    const theme = useAppTheme();
    if (placeholder.min == null && placeholder.max == null && from == null && to == null)
        return null;
    const parse = (v: string) =>
        v.trim() === "" || Number.isNaN(Number(v)) ? undefined : Number(v);
    const input = (
        value: number | undefined,
        ph: number | undefined,
        label: string,
        set: (v: string) => void
    ) => (
        <TextInput
            accessibilityLabel={`${title}, ${label}`}
            keyboardType="number-pad"
            placeholder={ph ? String(ph) : label}
            placeholderTextColor={theme.textPlaceholder}
            value={value === undefined ? "" : String(value)}
            onChangeText={set}
            style={[
                styles.rangeInput,
                { backgroundColor: theme.surface, color: theme.text, borderColor: theme.border },
            ]}
        />
    );
    return (
        <View style={styles.group}>
            <SectionLabel>{title}</SectionLabel>
            <View style={styles.range}>
                {input(from, placeholder.min, t("filters.from"), (v) => onChange(parse(v), to))}
                <Text style={{ color: theme.textSubtle, fontSize: 14 }}>{t("filters.to")}</Text>
                {input(to, placeholder.max, t("filters.to"), (v) => onChange(from, parse(v)))}
            </View>
        </View>
    );
}

/**
 * Filters (REQ 36) and sorting (REQ 37) in one sheet; several filters can be combined. Both are a
 * draft until "Show": closing the sheet any other way changes nothing.
 */
export function FilterSheet({
    visible,
    facets,
    value,
    onApply,
    onClose,
    countFor,
    sortKey: initialSortKey,
    sortDir: initialSortDir,
}: {
    visible: boolean;
    facets: Facets;
    value: LibraryFilters;
    onApply: (filters: LibraryFilters, sortKey: SortKey, sortDir: SortDir) => void;
    onClose: () => void;
    countFor: (filters: LibraryFilters) => number;
    sortKey: SortKey;
    sortDir: SortDir;
}) {
    const t = useT();
    const label = useValueLabel();
    const theme = useAppTheme();
    // The parent remounts the sheet (key) on every opening, so the draft starts from `value`.
    const [draft, setDraft] = useState<LibraryFilters>(value);
    const [sortKey, setSortKey] = useState<SortKey>(initialSortKey);
    const [sortDir, setSortDir] = useState<SortDir>(initialSortDir);
    const onSortChange = (key: SortKey, dir: SortDir) => {
        setSortKey(key);
        setSortDir(dir);
    };

    const rareSet =
        draft.keys.length +
        (draft.yearFrom != null || draft.yearTo != null ? 1 : 0) +
        (draft.bpmFrom != null || draft.bpmTo != null ? 1 : 0);
    const [moreOpen, setMoreOpen] = useState(rareSet > 0);

    const hasMain =
        facets.genres.length +
            facets.moods.length +
            facets.languages.length +
            facets.themes.length >
        0;
    const hasRare =
        facets.keys.length > 0 ||
        facets.years.min != null ||
        facets.years.max != null ||
        facets.bpm.min != null ||
        facets.bpm.max != null ||
        rareSet > 0;

    return (
        <Sheet
            visible={visible}
            onClose={onClose}
            title={t("filters.title")}
            tall
            footer={
                <View style={{ flexDirection: "row", gap: 10 }}>
                    {activeFilterCount(draft) > 0 && (
                        <AppButton
                            label={t("common.reset")}
                            variant="secondary"
                            onPress={() => setDraft(emptyFilters)}
                        />
                    )}
                    <AppButton
                        label={t("filters.show", { n: countFor(draft) })}
                        onPress={() => onApply(draft, sortKey, sortDir)}
                        style={{ flex: 1 }}
                    />
                </View>
            }
        >
            <View style={styles.groups}>
                <View style={styles.group}>
                    <View style={styles.sortHead}>
                        <SectionLabel>{t("home.sort")}</SectionLabel>
                        <IconButton
                            icon={sortDir === "asc" ? "sort-ascending" : "sort-descending"}
                            size={20}
                            label={t(sortDir === "asc" ? "sort.asc" : "sort.desc")}
                            onPress={() =>
                                onSortChange(sortKey, sortDir === "asc" ? "desc" : "asc")
                            }
                        />
                    </View>
                    <View style={styles.wrap}>
                        {SORT_KEYS.map((key) => (
                            <Chip
                                key={key}
                                label={t(`sort.${key}`)}
                                selected={key === sortKey}
                                onPress={() =>
                                    onSortChange(
                                        key,
                                        key === sortKey
                                            ? sortDir
                                            : key === "addedAt"
                                              ? "desc"
                                              : "asc"
                                    )
                                }
                            />
                        ))}
                    </View>
                </View>

                {!hasMain && (
                    <Text style={{ color: theme.textMuted, paddingVertical: 4 }}>
                        {t("filters.none")}
                    </Text>
                )}
                <ChipGroup
                    title={t("filters.genre")}
                    facets={facets.genres}
                    selected={draft.genres}
                    onChange={(genres) => setDraft({ ...draft, genres })}
                />
                <ChipGroup
                    title={t("filters.mood")}
                    facets={facets.moods}
                    selected={draft.moods}
                    translate={label}
                    onChange={(moods) => setDraft({ ...draft, moods })}
                />
                <ChipGroup
                    title={t("filters.language")}
                    facets={facets.languages}
                    selected={draft.languages}
                    translate={label}
                    onChange={(languages) => setDraft({ ...draft, languages })}
                />
                <ChipGroup
                    title={t("filters.theme")}
                    facets={facets.themes}
                    selected={draft.themes}
                    translate={label}
                    onChange={(themes) => setDraft({ ...draft, themes })}
                />

                {hasRare && (
                    <Animated.View layout={LinearTransition.duration(200)} style={styles.group}>
                        <Pressable
                            accessibilityRole="button"
                            accessibilityState={{ expanded: moreOpen }}
                            onPress={() => setMoreOpen(!moreOpen)}
                            style={styles.moreRow}
                        >
                            <Text style={{ color: theme.text, fontSize: 15, fontWeight: "600" }}>
                                {rareSet > 0
                                    ? t("filters.moreCount", { n: rareSet })
                                    : t("filters.more")}
                            </Text>
                            <MaterialCommunityIcons
                                name={moreOpen ? "chevron-up" : "chevron-down"}
                                size={20}
                                color={theme.textSubtle}
                            />
                        </Pressable>
                        {moreOpen && (
                            <Animated.View
                                entering={FadeIn.duration(180)}
                                exiting={FadeOut.duration(120)}
                                style={styles.groups}
                            >
                                <ChipGroup
                                    title={t("filters.key")}
                                    facets={facets.keys}
                                    selected={draft.keys}
                                    onChange={(keys) => setDraft({ ...draft, keys })}
                                />
                                <RangeInputs
                                    title={t("filters.year")}
                                    from={draft.yearFrom}
                                    to={draft.yearTo}
                                    placeholder={facets.years}
                                    onChange={(yearFrom, yearTo) =>
                                        setDraft({ ...draft, yearFrom, yearTo })
                                    }
                                />
                                <RangeInputs
                                    title={t("filters.bpm")}
                                    from={draft.bpmFrom}
                                    to={draft.bpmTo}
                                    placeholder={facets.bpm}
                                    onChange={(bpmFrom, bpmTo) =>
                                        setDraft({ ...draft, bpmFrom, bpmTo })
                                    }
                                />
                            </Animated.View>
                        )}
                    </Animated.View>
                )}
            </View>
        </Sheet>
    );
}

const styles = StyleSheet.create({
    groups: { gap: 20, paddingTop: 6 },
    group: { gap: 10 },
    sortHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
    moreRow: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        minHeight: 44,
    },
    wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    range: { flexDirection: "row", alignItems: "center", gap: 10 },
    rangeInput: {
        flex: 1,
        height: 44,
        borderRadius: 12,
        borderWidth: 1,
        paddingHorizontal: 12,
        fontSize: 15,
    },
});
