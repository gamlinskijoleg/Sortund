import { MaterialCommunityIcons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
    Alert,
    KeyboardAvoidingView,
    Platform,
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    TextInput,
    View,
} from "react-native";
import { AppScreen } from "../app-screen";
import {
    AppButton,
    Card,
    Chip,
    Field,
    IconButton,
    ListRow,
    SectionLabel,
    Segmented,
    Sheet,
} from "../ui/primitives";
import { SORT_KEYS } from "./filter-sheet";
import { useUnsavedChangesPrompt } from "../shared/unsaved-changes";
import type {
    SmartCondition,
    SmartField,
    SmartOp,
    SmartRules,
    SortDir,
    SortKey,
} from "../../data/types";
import { useT, useValueLabel, type TranslationKey } from "../../i18n";
import { collectFacets } from "../../library/filters";
import {
    conditionRange,
    evaluateSmartPlaylist,
    hasSetConditions,
    isConditionSet,
    rangeCondition,
} from "../../library/smart";
import { GENRES, KEYS, LANGUAGES, MOODS, THEMES, withLibraryValues } from "../../library/taxonomy";
import { usePlaylistStore } from "../../store/usePlaylistStore";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useAppTheme } from "../../theme/app-theme";

const FIELDS: SmartField[] = [
    "genre",
    "mood",
    "language",
    "theme",
    "year",
    "bpm",
    "key",
    "tag",
    "artist",
    "favourite",
];
/** Fields whose values come from a known list: chips, no free text. */
const ENUM: SmartField[] = ["genre", "mood", "language", "theme", "key"];

/** Comparison per field type: "contains" only makes sense for free text. */
function opsFor(field: SmartField): SmartOp[] {
    if (field === "artist" || field === "tag") return ["is", "isNot", "contains"];
    return ["is", "isNot"];
}

const OP_ICON: Partial<Record<SmartOp, keyof typeof MaterialCommunityIcons.glyphMap>> = {
    is: "equal",
    isNot: "not-equal-variant",
    contains: "text-search",
};

function newCondition(field: SmartField): SmartCondition {
    if (field === "favourite") return { field, op: "is", value: true };
    if (field === "year" || field === "bpm") return rangeCondition(field, undefined, undefined);
    return { field, op: "is", value: "" };
}

function useConditionText() {
    const t = useT();
    const label = useValueLabel();
    return (c: SmartCondition) => {
        if (c.field === "favourite") return t(c.value === true ? "smart.yes" : "smart.no");
        if (c.field === "year" || c.field === "bpm") {
            const { from, to } = conditionRange(c);
            if (from === undefined && to === undefined) return t("smart.noValue");
            if (from !== undefined && to !== undefined)
                return from === to ? String(from) : t("smart.between", { a: from, b: to });
            return from !== undefined
                ? `${t("smart.op.gte")} ${from}`
                : `${t("smart.op.lte")} ${to}`;
        }
        const value = label(String(c.value));
        if (!value) return t("smart.noValue");
        return `${t(`smart.op.${c.op}` as TranslationKey)} ${value}`;
    };
}

/** One step of the condition editor: number, title and its controls, divided from the next. */
function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
    const theme = useAppTheme();
    return (
        <View style={[styles.step, { borderTopColor: theme.border }]}>
            <View style={styles.stepHead}>
                <View style={[styles.stepNum, { backgroundColor: theme.surfaceStrong }]}>
                    <Text style={{ color: theme.text, fontSize: 12, fontWeight: "700" }}>{n}</Text>
                </View>
                <SectionLabel>{title}</SectionLabel>
            </View>
            {children}
        </View>
    );
}

/** Operator as a segmented control of icons, with the chosen operator's name next to it. */
function OperatorPicker({
    ops,
    value,
    onChange,
}: {
    ops: SmartOp[];
    value: SmartOp;
    onChange: (op: SmartOp) => void;
}) {
    const t = useT();
    const theme = useAppTheme();
    return (
        <View style={styles.opRow}>
            <View style={[styles.opGroup, { backgroundColor: theme.surface }]}>
                {ops.map((op) => {
                    const on = op === value;
                    return (
                        <Pressable
                            key={op}
                            accessibilityRole="button"
                            accessibilityLabel={t(`smart.op.${op}` as TranslationKey)}
                            accessibilityState={{ selected: on }}
                            onPress={() => onChange(op)}
                            style={[styles.opBtn, on && { backgroundColor: theme.accent }]}
                        >
                            <MaterialCommunityIcons
                                name={OP_ICON[op] ?? "equal"}
                                size={20}
                                color={on ? theme.inverseText : theme.text}
                            />
                        </Pressable>
                    );
                })}
            </View>
            <Text style={{ color: theme.textSubtle, fontSize: 14 }}>
                {t(`smart.op.${value}` as TranslationKey)}
            </Text>
        </View>
    );
}

/** Editor for one condition in three steps: what is checked, how, and against which value. */
function ConditionSheet({
    condition,
    isNew,
    valuesFor,
    onSave,
    onRemove,
    onClose,
}: {
    condition: SmartCondition | null;
    isNew: boolean;
    valuesFor: (field: SmartField) => string[];
    onSave: (c: SmartCondition) => void;
    onRemove: () => void;
    onClose: () => void;
}) {
    const t = useT();
    const theme = useAppTheme();
    const label = useValueLabel();
    const [draft, setDraft] = useState<SmartCondition | null>(condition);
    if (!condition || !draft) return null;
    const numeric = draft.field === "year" || draft.field === "bpm";
    const range = numeric ? conditionRange(draft) : {};
    const values = valuesFor(draft.field);
    const setRange = (from?: number, to?: number) =>
        setDraft(rangeCondition(draft.field as "year" | "bpm", from, to));
    const parse = (v: string) => (v.trim() ? Number(v) || undefined : undefined);

    return (
        <Sheet
            visible
            onClose={onClose}
            title={t(`smart.field.${draft.field}` as TranslationKey)}
            headerRight={
                isNew ? undefined : (
                    <IconButton
                        icon="delete-outline"
                        label={t("common.delete")}
                        onPress={onRemove}
                    />
                )
            }
            footer={<AppButton label={t("common.done")} onPress={() => onSave(draft)} />}
        >
            <View style={{ paddingHorizontal: 4 }}>
                <Step n={1} title={t("smart.what")}>
                    <View style={styles.wrap}>
                        {FIELDS.map((f) => (
                            <Chip
                                key={f}
                                label={t(`smart.field.${f}` as TranslationKey)}
                                selected={draft.field === f}
                                onPress={() => f !== draft.field && setDraft(newCondition(f))}
                            />
                        ))}
                    </View>
                </Step>

                {draft.field === "favourite" ? (
                    <Step n={2} title={t("smart.value")}>
                        <Segmented
                            value={draft.value === true ? "yes" : "no"}
                            onChange={(v) => setDraft({ ...draft, value: v === "yes" })}
                            options={[
                                { value: "yes", label: t("smart.yes") },
                                { value: "no", label: t("smart.no") },
                            ]}
                        />
                    </Step>
                ) : numeric ? (
                    <>
                        <Step n={2} title={t("smart.how")}>
                            <Text style={{ color: theme.textMuted, fontSize: 14 }}>
                                {t("smart.rangeHint")}
                            </Text>
                        </Step>
                        <Step n={3} title={t("smart.value")}>
                            <View style={{ flexDirection: "row", gap: 10 }}>
                                <View style={{ flex: 1 }}>
                                    <Field
                                        keyboardType="number-pad"
                                        value={range.from ? String(range.from) : ""}
                                        onChangeText={(v) => setRange(parse(v), range.to)}
                                        placeholder={t("filters.from")}
                                    />
                                </View>
                                <View style={{ flex: 1 }}>
                                    <Field
                                        keyboardType="number-pad"
                                        value={range.to ? String(range.to) : ""}
                                        onChangeText={(v) => setRange(range.from, parse(v))}
                                        placeholder={t("filters.to")}
                                    />
                                </View>
                            </View>
                        </Step>
                    </>
                ) : (
                    <>
                        <Step n={2} title={t("smart.how")}>
                            <OperatorPicker
                                ops={opsFor(draft.field)}
                                value={draft.op}
                                onChange={(op) => setDraft({ ...draft, op })}
                            />
                        </Step>
                        <Step n={3} title={t("smart.value")}>
                            {!ENUM.includes(draft.field) && (
                                <Field
                                    value={String(draft.value)}
                                    onChangeText={(v) => setDraft({ ...draft, value: v })}
                                    placeholder={t("smart.value")}
                                    autoCapitalize="none"
                                />
                            )}
                            {values.length > 0 && (
                                <View
                                    style={[
                                        styles.wrap,
                                        { marginTop: ENUM.includes(draft.field) ? 0 : 10 },
                                    ]}
                                >
                                    {values
                                        .slice(0, ENUM.includes(draft.field) ? undefined : 24)
                                        .map((v) => (
                                            <Chip
                                                key={v}
                                                label={label(v)}
                                                selected={
                                                    String(draft.value).toLowerCase() ===
                                                    v.toLowerCase()
                                                }
                                                onPress={() => setDraft({ ...draft, value: v })}
                                            />
                                        ))}
                                </View>
                            )}
                        </Step>
                    </>
                )}
            </View>
        </Sheet>
    );
}

/** Creates or edits a smart playlist defined by conditions (REQ 51–54). */
export default function SmartPlaylistScreen() {
    const { id } = useLocalSearchParams<{ id?: string }>();
    const t = useT();
    const theme = useAppTheme();
    const conditionText = useConditionText();
    const library = usePlayerStore((s) => s.libraryTracks);
    const existing = usePlaylistStore((s) =>
        id ? s.playlists.find((p) => p.id === id) : undefined
    );

    const [name, setName] = useState(existing?.name ?? "");
    // A new playlist starts without placeholder rows; conditions appear once they are filled in.
    const [rules, setRules] = useState<SmartRules>(existing?.rules ?? { match: "all", groups: [] });
    const [sortBy, setSortBy] = useState<SortKey>(existing?.sortBy ?? "title");
    const [sortDir, setSortDir] = useState<SortDir>(existing?.sortDir ?? "asc");
    const [limit, setLimit] = useState(existing?.limitCount ? String(existing.limitCount) : "");
    // `c: null` is a condition being added: it joins the rules only when saved with a value.
    const [editing, setEditing] = useState<{
        g: number;
        c: number | null;
        draft: SmartCondition;
    } | null>(null);
    const [sortOpen, setSortOpen] = useState(false);

    const facets = useMemo(() => collectFacets(library), [library]);
    const facetValues = (list: { value: string }[]) => list.map((f) => f.value);
    const valuesFor = (field: SmartField): string[] => {
        switch (field) {
            case "genre":
                return withLibraryValues(GENRES, facetValues(facets.genres));
            case "mood":
                return withLibraryValues(MOODS, facetValues(facets.moods));
            case "language":
                return withLibraryValues(LANGUAGES, facetValues(facets.languages));
            case "theme":
                return withLibraryValues(THEMES, facetValues(facets.themes));
            case "key":
                return withLibraryValues(KEYS, facetValues(facets.keys));
            case "tag":
                return [...new Set(library.flatMap((x) => x.tags ?? []))];
            case "artist":
                return [...new Set(library.map((x) => x.artist).filter(Boolean))];
            default:
                return [];
        }
    };

    const limitCount = limit.trim() ? Math.max(1, Number(limit) || 0) : undefined;
    const preview = useMemo(
        () => evaluateSmartPlaylist(library, rules, { sortBy, sortDir, limit: limitCount }).length,
        [library, rules, sortBy, sortDir, limitCount]
    );

    const setGroup = (g: number, conditions: SmartCondition[], match?: "all" | "any") =>
        setRules({
            ...rules,
            groups: rules.groups
                .map((group, gi) =>
                    gi === g ? { match: match ?? group.match, conditions } : group
                )
                .filter((group) => group.conditions.length > 0),
        });

    const addCondition = (g: number) =>
        setEditing({ g, c: null, draft: { field: "genre", op: "is", value: "" } });

    /** Saves the edited condition; an empty one is dropped instead of kept as "not set". */
    const commitCondition = (c: SmartCondition) => {
        if (!editing) return;
        const group = rules.groups[editing.g];
        if (editing.c === null) {
            if (isConditionSet(c)) {
                if (group) setGroup(editing.g, [...group.conditions, c]);
                else
                    setRules({
                        ...rules,
                        groups: [...rules.groups, { match: "all", conditions: [c] }],
                    });
            }
        } else if (group) {
            setGroup(
                editing.g,
                isConditionSet(c)
                    ? group.conditions.map((x, i) => (i === editing.c ? c : x))
                    : group.conditions.filter((_, i) => i !== editing.c)
            );
        }
        setEditing(null);
    };

    // A playlist without a filled-in condition would never contain anything.
    const canSave = !!name.trim() && hasSetConditions(rules);
    const snapshot = JSON.stringify({ name, rules, sortBy, sortDir, limit });
    const [initialSnapshot] = useState(snapshot);
    const saveRef = useRef<(() => void) | null>(null);
    const allowLeave = useUnsavedChangesPrompt(snapshot !== initialSnapshot, saveRef);
    const save = () => {
        if (!canSave) {
            Alert.alert(t("common.error"), t("unsaved.cannotSave"));
            return;
        }
        allowLeave();
        const store = usePlaylistStore.getState();
        const options = { sortBy, sortDir, limitCount };
        if (existing) store.update(existing.id, { name: name.trim(), rules, ...options });
        else {
            const created = store.createSmart(name, rules, options);
            router.replace({ pathname: "/playlist/[id]", params: { id: created.id } });
            return;
        }
        router.back();
    };
    useEffect(() => {
        saveRef.current = save;
    });
    const matchOptions = [
        { value: "all" as const, label: t("smart.all") },
        { value: "any" as const, label: t("smart.any") },
    ];

    return (
        <AppScreen>
            <View style={styles.bar}>
                <IconButton icon="close" label={t("common.cancel")} onPress={() => router.back()} />
                <Text
                    accessibilityRole="header"
                    style={{ color: theme.text, fontSize: 17, fontWeight: "600" }}
                >
                    {t("smart.header")}
                </Text>
                <IconButton
                    icon="check"
                    label={t("common.save")}
                    disabled={!canSave}
                    onPress={save}
                />
            </View>
            <KeyboardAvoidingView
                style={{ flex: 1 }}
                behavior={Platform.OS === "ios" ? "padding" : undefined}
            >
                <ScrollView
                    showsVerticalScrollIndicator={false}
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={{ padding: 16, paddingBottom: 200, gap: 26 }}
                    keyboardShouldPersistTaps="handled"
                >
                    <TextInput
                        value={name}
                        onChangeText={setName}
                        placeholder={t("playlist.name")}
                        placeholderTextColor={theme.textPlaceholder}
                        accessibilityLabel={t("playlist.name")}
                        style={[styles.name, { color: theme.text }]}
                    />

                    {rules.groups.length > 1 && (
                        <View style={styles.headRow}>
                            <SectionLabel>{t("smart.betweenGroups")}</SectionLabel>
                            <Segmented
                                small
                                value={rules.match}
                                onChange={(match) => setRules({ ...rules, match })}
                                options={matchOptions}
                            />
                        </View>
                    )}

                    {(rules.groups.length
                        ? rules.groups
                        : [{ match: "all" as const, conditions: [] }]
                    ).map((group, gi) => (
                        <View key={gi} style={{ gap: 10 }}>
                            <View style={styles.headRow}>
                                <SectionLabel>
                                    {rules.groups.length > 1
                                        ? t("smart.groupN", { n: gi + 1 })
                                        : t("smart.conditions")}
                                </SectionLabel>
                                {group.conditions.length > 1 && (
                                    <Segmented
                                        small
                                        value={group.match}
                                        onChange={(match) => setGroup(gi, group.conditions, match)}
                                        options={matchOptions}
                                    />
                                )}
                            </View>
                            <Card>
                                {group.conditions.map((c, ci) => (
                                    <Pressable
                                        key={ci}
                                        accessibilityRole="button"
                                        onPress={() => setEditing({ g: gi, c: ci, draft: c })}
                                        style={({ pressed }) => [
                                            styles.condRow,
                                            ci > 0 && {
                                                borderTopWidth: StyleSheet.hairlineWidth,
                                                borderTopColor: theme.border,
                                            },
                                            pressed && { backgroundColor: theme.surfaceStrong },
                                        ]}
                                    >
                                        <View style={{ flex: 1 }}>
                                            <Text style={{ color: theme.textSubtle, fontSize: 13 }}>
                                                {t(`smart.field.${c.field}` as TranslationKey)}
                                            </Text>
                                            <Text
                                                style={{
                                                    color: theme.text,
                                                    fontSize: 15,
                                                    marginTop: 2,
                                                }}
                                                numberOfLines={1}
                                            >
                                                {conditionText(c)}
                                            </Text>
                                        </View>
                                        <MaterialCommunityIcons
                                            name="chevron-right"
                                            size={20}
                                            color={theme.textSubtle}
                                        />
                                    </Pressable>
                                ))}
                                <ListRow
                                    first={group.conditions.length === 0}
                                    icon="plus"
                                    title={t("smart.addCondition")}
                                    onPress={() => addCondition(gi)}
                                />
                            </Card>
                        </View>
                    ))}

                    {rules.groups.length > 0 && (
                        <Pressable
                            accessibilityRole="button"
                            onPress={() => addCondition(rules.groups.length)}
                            hitSlop={8}
                            style={{ marginTop: -12 }}
                        >
                            <Text style={{ color: theme.textMuted, fontSize: 14 }}>
                                {t("smart.addGroup")}
                            </Text>
                        </Pressable>
                    )}

                    <View style={{ gap: 10 }}>
                        <SectionLabel>{t("smart.options")}</SectionLabel>
                        <Card>
                            <ListRow
                                first
                                title={t("smart.limit")}
                                right={
                                    <TextInput
                                        value={limit}
                                        onChangeText={setLimit}
                                        keyboardType="number-pad"
                                        placeholder={t("smart.noLimit")}
                                        placeholderTextColor={theme.textPlaceholder}
                                        accessibilityLabel={t("smart.limit")}
                                        style={[
                                            styles.limit,
                                            {
                                                color: theme.text,
                                                backgroundColor: theme.surfaceStrong,
                                            },
                                        ]}
                                    />
                                }
                            />
                            <ListRow
                                title={t("smart.sort")}
                                value={`${t(`sort.${sortBy}`)}, ${t(sortDir === "asc" ? "sort.asc" : "sort.desc").toLowerCase()}`}
                                chevron
                                onPress={() => setSortOpen(true)}
                            />
                        </Card>
                    </View>

                    <View style={{ gap: 12 }}>
                        <Text style={{ color: theme.textMuted, textAlign: "center", fontSize: 14 }}>
                            {t("smart.preview", { n: preview })}
                        </Text>
                        <AppButton label={t("common.save")} disabled={!canSave} onPress={save} />
                    </View>
                </ScrollView>
            </KeyboardAvoidingView>

            <ConditionSheet
                key={editing ? `${editing.g}-${editing.c ?? "new"}` : "none"}
                condition={editing?.draft ?? null}
                isNew={editing?.c === null}
                valuesFor={valuesFor}
                onClose={() => setEditing(null)}
                onSave={commitCondition}
                onRemove={() => {
                    if (!editing || editing.c === null) return;
                    const group = rules.groups[editing.g]!;
                    setGroup(
                        editing.g,
                        group.conditions.filter((_, i) => i !== editing.c)
                    );
                    setEditing(null);
                }}
            />

            <Sheet visible={sortOpen} onClose={() => setSortOpen(false)} title={t("smart.sort")}>
                <View style={{ gap: 16, paddingHorizontal: 4 }}>
                    <View style={styles.wrap}>
                        {SORT_KEYS.map((k) => (
                            <Chip
                                key={k}
                                label={t(`sort.${k}`)}
                                selected={sortBy === k}
                                onPress={() => setSortBy(k)}
                            />
                        ))}
                    </View>
                    <Segmented
                        value={sortDir}
                        onChange={setSortDir}
                        options={[
                            { value: "asc", label: t("sort.asc") },
                            { value: "desc", label: t("sort.desc") },
                        ]}
                    />
                </View>
            </Sheet>
        </AppScreen>
    );
}

const styles = StyleSheet.create({
    bar: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        height: 52,
        paddingHorizontal: 6,
    },
    barBtn: {
        minWidth: 80,
        height: 44,
        justifyContent: "center",
        alignItems: "center",
        paddingHorizontal: 10,
    },
    name: { fontSize: 26, fontWeight: "800", letterSpacing: -0.5, paddingVertical: 4 },
    headRow: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        minHeight: 38,
    },
    condRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 10,
        minHeight: 58,
    },
    wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    step: { gap: 12, paddingVertical: 16, borderTopWidth: StyleSheet.hairlineWidth },
    stepHead: { flexDirection: "row", alignItems: "center", gap: 8 },
    stepNum: {
        width: 22,
        height: 22,
        borderRadius: 11,
        alignItems: "center",
        justifyContent: "center",
    },
    opRow: { flexDirection: "row", alignItems: "center", gap: 12 },
    opGroup: { flexDirection: "row", borderRadius: 12, padding: 4, gap: 4 },
    opBtn: {
        width: 48,
        height: 38,
        borderRadius: 9,
        alignItems: "center",
        justifyContent: "center",
    },
    limit: {
        minWidth: 72,
        height: 34,
        borderRadius: 8,
        paddingHorizontal: 10,
        fontSize: 15,
        textAlign: "center",
    },
});
