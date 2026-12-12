import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import Animated, { FadeIn, FadeOut, LinearTransition } from "react-native-reanimated";
import { SORT_KEYS, type SortDir, type SortKey } from "../../data/types";
import { useT, useValueLabel, type TranslationKey } from "../../i18n";
import {
    activeFilterCount,
    bucketsInRange,
    emptyFilters,
    isCustomRange,
    toggleBucket,
    type BucketFacet,
    type Facet,
    type Facets,
    type LibraryFilters,
    type NumberRange,
} from "../../library/filters";
import { useAppTheme } from "../../theme/app-theme";
import { AppButton, Chip, PopoverMenu, Sheet, type IconName } from "../ui/primitives";

const layout = LinearTransition.duration(200);

/** Chips beyond this are folded behind a "N more" chip until the group is opened. */
const FOLD_AFTER = 8;

/** Words for the order button: they depend on what is sorted ("A-Z", "Newest", "Slowest"). */
const ORDER_LABELS: Record<SortKey, Record<SortDir, TranslationKey>> = {
    title: { asc: "sort.az", desc: "sort.za" },
    artist: { asc: "sort.az", desc: "sort.za" },
    year: { asc: "sort.older", desc: "sort.newer" },
    addedAt: { asc: "sort.older", desc: "sort.newer" },
    bpm: { asc: "sort.slower", desc: "sort.faster" },
};

/** Outlined pill used by the sort row, so it never looks like a filter chip. */
function OutlineButton({
    label,
    accessibilityLabel,
    leftIcon,
    rightIcon,
    onPress,
    expanded,
}: {
    label: string;
    accessibilityLabel?: string;
    leftIcon?: IconName;
    rightIcon?: IconName;
    onPress: (pageY: number) => void;
    expanded?: boolean;
}) {
    const theme = useAppTheme();
    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel ?? label}
            accessibilityState={expanded === undefined ? undefined : { expanded }}
            onPress={(e) => onPress(e.nativeEvent.pageY)}
            style={({ pressed }) => [
                styles.outline,
                { borderColor: theme.surfaceStrong },
                pressed && { backgroundColor: theme.surface },
            ]}
        >
            {leftIcon && (
                <MaterialCommunityIcons name={leftIcon} size={17} color={theme.textSubtle} />
            )}
            <Text style={{ color: theme.text, fontSize: 14, fontWeight: "500" }} numberOfLines={1}>
                {label}
            </Text>
            {rightIcon && (
                <MaterialCommunityIcons name={rightIcon} size={18} color={theme.textSubtle} />
            )}
        </Pressable>
    );
}

/** Sorting takes one row: what to sort by (a short menu) and the order. */
function SortRow({
    sortKey,
    sortDir,
    onChange,
}: {
    sortKey: SortKey;
    sortDir: SortDir;
    onChange: (key: SortKey, dir: SortDir) => void;
}) {
    const t = useT();
    const theme = useAppTheme();
    const [menuY, setMenuY] = useState<number | undefined>(undefined);
    const order = t(ORDER_LABELS[sortKey][sortDir]);
    return (
        <View style={[styles.sortRow, { borderBottomColor: theme.surfaceStrong }]}>
            <Text style={{ flex: 1, color: theme.textSubtle, fontSize: 15 }}>{t("home.sort")}</Text>
            <OutlineButton
                label={t(`sort.${sortKey}`)}
                accessibilityLabel={`${t("home.sort")}: ${t(`sort.${sortKey}`)}`}
                rightIcon="chevron-down"
                expanded={menuY !== undefined}
                onPress={setMenuY}
            />
            <OutlineButton
                label={order}
                accessibilityLabel={t("sort.order", { dir: order })}
                leftIcon="swap-vertical"
                onPress={() => onChange(sortKey, sortDir === "asc" ? "desc" : "asc")}
            />
            <PopoverMenu
                visible={menuY !== undefined}
                anchorY={menuY}
                onClose={() => setMenuY(undefined)}
                items={SORT_KEYS.map((key) => ({
                    label: t(`sort.${key}`),
                    selected: key === sortKey,
                    // A new key starts in its natural order: newest additions first, the rest ascending.
                    onPress: () =>
                        onChange(
                            key,
                            key === sortKey ? sortDir : key === "addedAt" ? "desc" : "asc"
                        ),
                }))}
            />
        </View>
    );
}

function GroupHead({ title, selected }: { title: string; selected: number }) {
    const t = useT();
    const theme = useAppTheme();
    return (
        <View style={styles.groupHead}>
            <Text style={{ color: theme.text, fontSize: 16, fontWeight: "600" }}>{title}</Text>
            {selected > 0 && (
                <Text style={{ color: theme.textSubtle, fontSize: 13 }}>
                    {t("filters.selected", { n: selected })}
                </Text>
            )}
        </View>
    );
}

/** One facet: a heading and chips with track counts; long groups fold behind "N more". */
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
    const [open, setOpen] = useState(false);
    if (facets.length === 0) return null;
    const show = (v: string) => (translate ? translate(v) : v);
    const foldable = facets.length > FOLD_AFTER + 1;
    // Selected values stay visible in a folded group, so nothing chosen is ever hidden.
    const visible =
        open || !foldable
            ? facets
            : facets.filter((f, i) => i < FOLD_AFTER || selected.includes(f.value));
    const hidden = facets.length - visible.length;
    return (
        <Animated.View layout={layout} style={styles.group}>
            <GroupHead title={title} selected={selected.length} />
            <View style={styles.wrap}>
                {visible.map((f, i) => {
                    const active = selected.includes(f.value);
                    return (
                        <Animated.View
                            key={f.value}
                            layout={layout}
                            entering={i >= FOLD_AFTER ? FadeIn.duration(180) : undefined}
                            exiting={FadeOut.duration(120)}
                        >
                            <Chip
                                label={show(f.value)}
                                count={f.count}
                                selected={active}
                                icon={active ? "check" : undefined}
                                onPress={() =>
                                    onChange(
                                        active
                                            ? selected.filter((s) => s !== f.value)
                                            : [...selected, f.value]
                                    )
                                }
                            />
                        </Animated.View>
                    );
                })}
                {foldable && (
                    <Animated.View layout={layout}>
                        <Chip
                            tone="muted"
                            label={
                                open ? t("filters.showLess") : t("filters.showMore", { n: hidden })
                            }
                            onPress={() => setOpen(!open)}
                        />
                    </Animated.View>
                )}
            </View>
        </Animated.View>
    );
}

/** Preset ranges (decades, tempo classes) as chips, plus "Custom range" with two number fields. */
function RangeGroup({
    title,
    buckets,
    range,
    bounds,
    labelFor,
    onChange,
}: {
    title: string;
    buckets: BucketFacet[];
    range: NumberRange;
    bounds: { min?: number; max?: number };
    labelFor: (b: BucketFacet) => string;
    onChange: (range: NumberRange) => void;
}) {
    const t = useT();
    const theme = useAppTheme();
    const custom = isCustomRange(range, buckets);
    const [inputsOpen, setInputsOpen] = useState(custom);
    if (buckets.length === 0 && range.from == null && range.to == null) return null;
    const selected = custom ? [] : bucketsInRange(range, buckets);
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
        <Animated.View layout={layout} style={styles.group}>
            <GroupHead title={title} selected={custom ? 1 : selected.length} />
            <View style={styles.wrap}>
                {buckets.map((b) => {
                    const active = selected.includes(b.id);
                    return (
                        <Chip
                            key={b.id}
                            label={labelFor(b)}
                            count={b.count}
                            selected={active}
                            icon={active ? "check" : undefined}
                            onPress={() => onChange(toggleBucket(range, b.id, buckets))}
                        />
                    );
                })}
                <Chip
                    tone="muted"
                    label={t("filters.custom")}
                    selected={custom}
                    icon={custom ? "check" : undefined}
                    onPress={() => setInputsOpen(!inputsOpen)}
                />
            </View>
            {inputsOpen && (
                <Animated.View
                    entering={FadeIn.duration(180)}
                    exiting={FadeOut.duration(120)}
                    style={styles.range}
                >
                    {input(range.from, bounds.min, t("filters.from"), (v) =>
                        onChange({ from: parse(v), to: range.to })
                    )}
                    <Text style={{ color: theme.textSubtle, fontSize: 14 }}>{t("filters.to")}</Text>
                    {input(range.to, bounds.max, t("filters.to"), (v) =>
                        onChange({ from: range.from, to: parse(v) })
                    )}
                </Animated.View>
            )}
        </Animated.View>
    );
}

/**
 * Sorting and filters in one sheet; several filters can be combined. Both are a draft until
 * "Show": closing the sheet any other way changes nothing.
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

    const decadeLabel = (b: BucketFacet) => {
        const year = Number(b.id);
        const y = year >= 1930 && year < 2000 ? String(year).slice(2) : String(year);
        return t(year < 2000 ? "filters.decadeOld" : "filters.decadeNew", { y });
    };
    const tempoLabel = (b: BucketFacet) => {
        switch (b.id) {
            case "slow":
                return t("filters.tempo.slow");
            case "medium":
                return t("filters.tempo.medium");
            case "fast":
                return t("filters.tempo.fast");
            default:
                return t("filters.tempo.veryFast");
        }
    };

    const hasAny =
        facets.genres.length +
            facets.moods.length +
            facets.languages.length +
            facets.themes.length +
            facets.keys.length +
            facets.decades.length +
            facets.tempos.length >
        0;

    return (
        <Sheet
            visible={visible}
            onClose={onClose}
            title={t("filters.title")}
            tall
            headerRight={
                activeFilterCount(draft) > 0 ? (
                    <Pressable
                        accessibilityRole="button"
                        onPress={() => setDraft(emptyFilters)}
                        hitSlop={8}
                        style={styles.reset}
                    >
                        <Text style={{ color: theme.textSubtle, fontSize: 15 }}>
                            {t("common.reset")}
                        </Text>
                    </Pressable>
                ) : undefined
            }
            footer={
                <AppButton
                    label={t("filters.show", { n: countFor(draft) })}
                    onPress={() => onApply(draft, sortKey, sortDir)}
                />
            }
        >
            <SortRow
                sortKey={sortKey}
                sortDir={sortDir}
                onChange={(key, dir) => {
                    setSortKey(key);
                    setSortDir(dir);
                }}
            />
            <View style={styles.groups}>
                {!hasAny && (
                    <Text style={{ color: theme.textMuted, paddingVertical: 4 }}>
                        {t("filters.none")}
                    </Text>
                )}
                <ChipGroup
                    title={t("filters.genre")}
                    facets={facets.genres}
                    selected={draft.genres}
                    translate={label}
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
                <RangeGroup
                    title={t("filters.decade")}
                    buckets={facets.decades}
                    range={{ from: draft.yearFrom, to: draft.yearTo }}
                    bounds={facets.years}
                    labelFor={decadeLabel}
                    onChange={(r) => setDraft({ ...draft, yearFrom: r.from, yearTo: r.to })}
                />
                <RangeGroup
                    title={t("filters.bpm")}
                    buckets={facets.tempos}
                    range={{ from: draft.bpmFrom, to: draft.bpmTo }}
                    bounds={facets.bpm}
                    labelFor={tempoLabel}
                    onChange={(r) => setDraft({ ...draft, bpmFrom: r.from, bpmTo: r.to })}
                />
                <ChipGroup
                    title={t("filters.key")}
                    facets={facets.keys}
                    selected={draft.keys}
                    onChange={(keys) => setDraft({ ...draft, keys })}
                />
            </View>
        </Sheet>
    );
}

const styles = StyleSheet.create({
    sortRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingTop: 4,
        paddingBottom: 16,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    outline: {
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        height: 36,
        paddingHorizontal: 12,
        borderRadius: 18,
        borderWidth: 1,
        maxWidth: 170,
    },
    groups: { gap: 24, paddingTop: 20 },
    group: { gap: 12 },
    groupHead: { flexDirection: "row", alignItems: "baseline", gap: 8 },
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
    reset: { height: 44, justifyContent: "center", paddingHorizontal: 8 },
});
