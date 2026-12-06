import React, { useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import type { SortDir, SortKey } from "../../data/types";
import { useT, useValueLabel } from "../../i18n";
import {
    activeFilterCount,
    emptyFilters,
    type Facet,
    type Facets,
    type LibraryFilters,
} from "../../library/filters";
import { useAppTheme } from "../../theme/app-theme";
import { AppButton, Chip, CollapsibleCard, Segmented, Sheet } from "../ui/primitives";

export const SORT_KEYS: SortKey[] = ["title", "artist", "year", "addedAt", "bpm"];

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
    const t = useT();
    if (facets.length === 0) return null;
    const show = (v: string) => (translate ? translate(v) : v);
    const summary =
        selected.length === 0
            ? t("filters.any")
            : selected.length <= 2
              ? selected.map(show).join(", ")
              : t("filters.selected", { n: selected.length });
    return (
        <CollapsibleCard
            title={title}
            summary={summary}
            highlight={selected.length > 0}
            defaultOpen={selected.length > 0}
        >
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
        </CollapsibleCard>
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
    const set = from !== undefined || to !== undefined;
    const summary =
        from !== undefined && to !== undefined
            ? `${from}–${to}`
            : from !== undefined
              ? `≥ ${from}`
              : to !== undefined
                ? `≤ ${to}`
                : t("filters.any");
    return (
        <CollapsibleCard title={title} summary={summary} highlight={set} defaultOpen={set}>
            <View style={styles.range}>
                {input(from, placeholder.min, t("filters.from"), (v) => onChange(parse(v), to))}
                <Text style={{ color: theme.textSubtle, fontSize: 14 }}>{t("filters.to")}</Text>
                {input(to, placeholder.max, t("filters.to"), (v) => onChange(from, parse(v)))}
            </View>
        </CollapsibleCard>
    );
}

/** Filters (REQ 36) and sorting (REQ 37) in one sheet; several filters can be combined. */
export function FilterSheet({
    visible,
    facets,
    value,
    onApply,
    onClose,
    countFor,
    sortKey,
    sortDir,
    onSortChange,
}: {
    visible: boolean;
    facets: Facets;
    value: LibraryFilters;
    onApply: (filters: LibraryFilters) => void;
    onClose: () => void;
    countFor: (filters: LibraryFilters) => number;
    sortKey: SortKey;
    sortDir: SortDir;
    onSortChange: (key: SortKey, dir: SortDir) => void;
}) {
    const t = useT();
    const label = useValueLabel();
    const theme = useAppTheme();
    // The parent remounts the sheet (key) on every opening, so the draft starts from `value`.
    const [draft, setDraft] = useState<LibraryFilters>(value);

    const hasFacets =
        facets.genres.length +
            facets.moods.length +
            facets.languages.length +
            facets.themes.length >
        0;

    return (
        <Sheet
            visible={visible}
            onClose={onClose}
            title={t("filters.title")}
            tall
            footer={
                <View style={{ flexDirection: "row", gap: 10 }}>
                    <AppButton
                        label={t("common.reset")}
                        variant="secondary"
                        disabled={activeFilterCount(draft) === 0}
                        onPress={() => setDraft(emptyFilters)}
                    />
                    <AppButton
                        label={t("filters.show", { n: countFor(draft) })}
                        onPress={() => onApply(draft)}
                        style={{ flex: 1 }}
                    />
                </View>
            }
        >
            <View style={styles.cards}>
                <CollapsibleCard
                    title={t("home.sort")}
                    summary={`${t(`sort.${sortKey}`)} · ${t(sortDir === "asc" ? "sort.asc" : "sort.desc")}`}
                >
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
                    <View style={{ marginTop: 12 }}>
                        <Segmented<SortDir>
                            options={[
                                { value: "asc", label: t("sort.asc") },
                                { value: "desc", label: t("sort.desc") },
                            ]}
                            value={sortDir}
                            onChange={(dir) => onSortChange(sortKey, dir)}
                        />
                    </View>
                </CollapsibleCard>

                {!hasFacets && (
                    <Text
                        style={{ color: theme.textMuted, paddingVertical: 8, paddingHorizontal: 4 }}
                    >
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
                    onChange={(yearFrom, yearTo) => setDraft({ ...draft, yearFrom, yearTo })}
                />
                <RangeInputs
                    title={t("filters.bpm")}
                    from={draft.bpmFrom}
                    to={draft.bpmTo}
                    placeholder={facets.bpm}
                    onChange={(bpmFrom, bpmTo) => setDraft({ ...draft, bpmFrom, bpmTo })}
                />
            </View>
        </Sheet>
    );
}

const styles = StyleSheet.create({
    cards: { gap: 10, paddingTop: 6 },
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
