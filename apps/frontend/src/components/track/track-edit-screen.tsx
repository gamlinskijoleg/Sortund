import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import {
    ActivityIndicator,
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
    Chip,
    EmptyState,
    Field,
    IconButton,
    ListRow,
    Section,
    Sheet,
    Toggle,
    TopBar,
} from "../ui/primitives";
import { useUnsavedChangesPrompt } from "../shared/unsaved-changes";
import { saveTrackEdits } from "../../data/library";
import { trackYear } from "../../library/track-utils";
import { GENRES, MOODS } from "../../library/taxonomy";
import { isOneOf } from "../../utils/guards";
import { useLibraryStore } from "../../store/useLibraryStore";
import { useT, useValueLabel } from "../../i18n";
import { useAppTheme } from "../../theme/app-theme";
import { writeTagsWithFeedback } from "./write-tags";
import { canWriteTags, ensureWriteAccess } from "../../library/tag-writer";
import { showToast } from "../../feedback/feedback-store";

function Select({
    label,
    value,
    placeholder,
    onPress,
}: {
    label: string;
    value: string;
    placeholder: string;
    onPress: () => void;
}) {
    const theme = useAppTheme();
    return (
        <View style={{ flex: 1, gap: 6 }}>
            <Text style={{ color: theme.textSubtle, fontSize: 13 }}>{label}</Text>
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${label}: ${value || placeholder}`}
                onPress={onPress}
                style={({ pressed }) => [
                    styles.select,
                    {
                        backgroundColor: pressed ? theme.surfaceStrong : theme.surface,
                        borderColor: theme.border,
                    },
                ]}
            >
                <Text
                    style={{
                        color: value ? theme.text : theme.textPlaceholder,
                        fontSize: 16,
                        flex: 1,
                    }}
                    numberOfLines={1}
                >
                    {value || placeholder}
                </Text>
                <MaterialCommunityIcons name="chevron-down" size={20} color={theme.textSubtle} />
            </Pressable>
        </View>
    );
}

function OptionSheet({
    visible,
    title,
    options,
    value,
    onPick,
    onClose,
    allowCustom,
}: {
    visible: boolean;
    title: string;
    options: { value: string; label: string }[];
    value: string;
    onPick: (v: string) => void;
    onClose: () => void;
    allowCustom?: boolean;
}) {
    const t = useT();
    const theme = useAppTheme();
    const [custom, setCustom] = useState("");
    // The custom value field starts empty every time the sheet opens.
    const close = () => {
        setCustom("");
        onClose();
    };
    const pick = (v: string) => {
        onPick(v);
        close();
    };
    return (
        <Sheet visible={visible} onClose={close} title={title}>
            <View style={{ borderRadius: 16, overflow: "hidden", backgroundColor: theme.surface }}>
                <ListRow
                    first
                    title={t("edit.notSet")}
                    onPress={() => pick("")}
                    right={
                        !value ? (
                            <MaterialCommunityIcons name="check" size={20} color={theme.text} />
                        ) : undefined
                    }
                />
                {options.map((o) => (
                    <ListRow
                        key={o.value}
                        title={o.label}
                        onPress={() => pick(o.value)}
                        right={
                            value === o.value ? (
                                <MaterialCommunityIcons name="check" size={20} color={theme.text} />
                            ) : undefined
                        }
                    />
                ))}
            </View>
            {allowCustom && (
                <View style={{ flexDirection: "row", gap: 8, marginTop: 14 }}>
                    <View style={{ flex: 1 }}>
                        <Field
                            value={custom}
                            onChangeText={setCustom}
                            placeholder={t("edit.customValue")}
                            autoCapitalize="none"
                            onSubmitEditing={() => custom.trim() && pick(custom.trim())}
                        />
                    </View>
                    <AppButton
                        label={t("common.done")}
                        variant="secondary"
                        disabled={!custom.trim()}
                        onPress={() => pick(custom.trim())}
                    />
                </View>
            )}
        </Sheet>
    );
}

/** Manual editing of metadata and tags. */
export default function TrackEditScreen() {
    const { assetId } = useLocalSearchParams<{ assetId: string }>();
    const t = useT();
    const label = useValueLabel();
    const theme = useAppTheme();
    const track = useLibraryStore((s) => s.allTracks.find((x) => x.assetId === assetId));

    const [title, setTitle] = useState(track?.title ?? "");
    const [artist, setArtist] = useState(track?.artist ?? "");
    const [album, setAlbum] = useState(track?.album ?? "");
    const [year, setYear] = useState(track ? String(trackYear(track) ?? "") : "");
    const [genre, setGenre] = useState(track?.genre ?? "");
    const [mood, setMood] = useState(track?.mood ?? "");
    const [userTags, setUserTags] = useState<string[]>(track?.userTags ?? []);
    const [removedTags, setRemovedTags] = useState<string[]>(track?.removedTags ?? []);
    const [showRemoved, setShowRemoved] = useState(false);
    const [newTag, setNewTag] = useState("");
    const [writeFile, setWriteFile] = useState(false);
    const [saving, setSaving] = useState(false);
    const savingRef = useRef(false);
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);
    const [picker, setPicker] = useState<"genre" | "mood" | null>(null);

    const sameList = (a: string[], b: string[] | undefined) =>
        a.length === (b ?? []).length && a.every((x, i) => x === (b ?? [])[i]);
    const dirty =
        !!track &&
        (title !== track.title ||
            artist !== (track.artist ?? "") ||
            album !== (track.album ?? "") ||
            year !== String(trackYear(track) ?? "") ||
            genre !== (track.genre ?? "") ||
            mood !== (track.mood ?? "") ||
            !sameList(userTags, track.userTags) ||
            !sameList(removedTags, track.removedTags));
    // The leave prompt offers the same save as the header button.
    const saveRef = useRef<(() => void) | null>(null);
    const allowLeave = useUnsavedChangesPrompt(dirty, saveRef);
    const save = async () => {
        if (!track || savingRef.current) return;
        const yearNumber = year.trim() ? Number(year) : undefined;
        if (
            yearNumber !== undefined &&
            (!Number.isInteger(yearNumber) || yearNumber < 1000 || yearNumber > 2100)
        ) {
            showToast(t("edit.invalidYear"), "error");
            return;
        }
        savingRef.current = true;
        let corrections: Promise<boolean>;
        try {
            // Saved locally right away (an empty artist is allowed: it shows as "Unknown artist";
            // an empty title keeps the current one);
            // the genre/mood corrections are uploaded without holding up the screen.
            corrections = saveTrackEdits(track.assetId, {
                title,
                artist,
                album,
                year: yearNumber,
                genre,
                mood,
                userTags,
                removedTags,
            });
        } catch (error) {
            savingRef.current = false;
            showToast(String(error), "error");
            return;
        }
        try {
            if (writeFile) {
                setSaving(true);
                const updated =
                    useLibraryStore.getState().allTracks.find((x) => x.assetId === track.assetId) ??
                    track;
                await writeTagsWithFeedback(updated, t);
            }
        } finally {
            savingRef.current = false;
            if (mountedRef.current) setSaving(false);
        }
        if (mountedRef.current) {
            allowLeave();
            router.back();
        }
        void corrections.then((sent) => {
            if (sent) showToast(t("edit.correctionSent"), "success");
        });
    };
    useEffect(() => {
        saveRef.current = () => void save();
    });

    if (!track)
        return (
            <AppScreen>
                <View style={{ paddingHorizontal: 8 }}>
                    <TopBar />
                </View>
                <EmptyState icon="music-note-off" text={t("track.notFound")} />
            </AppScreen>
        );

    // The permission is asked as soon as the switch is turned on, not only at saving.
    const writable = canWriteTags(track);
    const toggleWriteFile = async (on: boolean) => {
        if (!on) {
            setWriteFile(false);
            return;
        }
        setWriteFile(true);
        if ((await ensureWriteAccess(track)) === "denied") {
            setWriteFile(false);
            showToast(t("track.writeTagsDenied"));
        }
    };

    const aiTags = [...new Set((track.tagDetails ?? []).map((x) => x.label))];
    const isRemoved = (tag: string) =>
        removedTags.some((r) => r.toLowerCase() === tag.toLowerCase());
    const activeAi = aiTags.filter((x) => !isRemoved(x));
    const removedAi = aiTags.filter(isRemoved);

    const addTag = () => {
        const tag = newTag.trim();
        if (tag && !userTags.some((x) => x.toLowerCase() === tag.toLowerCase()))
            setUserTags([...userTags, tag]);
        setNewTag("");
    };

    const genreOptions = [
        ...new Set<string>([...GENRES, ...(genre && !isOneOf(GENRES, genre) ? [genre] : [])]),
    ].map((g) => ({ value: g, label: label(g) }));

    return (
        <AppScreen>
            <View style={styles.bar}>
                <IconButton icon="close" label={t("common.cancel")} onPress={() => router.back()} />
                <Text
                    accessibilityRole="header"
                    style={{ color: theme.text, fontSize: 17, fontWeight: "600" }}
                >
                    {t("edit.header")}
                </Text>
                {saving ? (
                    <View style={styles.barBtn}>
                        <ActivityIndicator color={theme.text} />
                    </View>
                ) : (
                    <IconButton icon="check" label={t("common.save")} onPress={() => void save()} />
                )}
            </View>
            <KeyboardAvoidingView
                style={{ flex: 1 }}
                behavior={Platform.OS === "ios" ? "padding" : undefined}
            >
                <ScrollView
                    showsVerticalScrollIndicator={false}
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={{ padding: 16, paddingBottom: 200, gap: 14 }}
                    keyboardShouldPersistTaps="handled"
                >
                    <Field label={t("edit.title")} value={title} onChangeText={setTitle} />
                    <Field
                        label={t("edit.artist")}
                        value={artist}
                        onChangeText={setArtist}
                        placeholder={t("track.unknownArtist")}
                    />
                    <View style={styles.row}>
                        <View style={{ flex: 1 }}>
                            <Field label={t("edit.album")} value={album} onChangeText={setAlbum} />
                        </View>
                        <View style={{ width: 110 }}>
                            <Field
                                label={t("edit.year")}
                                value={year}
                                onChangeText={setYear}
                                keyboardType="number-pad"
                                maxLength={4}
                            />
                        </View>
                    </View>
                    <View style={styles.row}>
                        <Select
                            label={t("edit.genre")}
                            value={genre ? label(genre) : ""}
                            placeholder={t("edit.notSet")}
                            onPress={() => setPicker("genre")}
                        />
                        <Select
                            label={t("edit.mood")}
                            value={mood ? label(mood) : ""}
                            placeholder={t("edit.notSet")}
                            onPress={() => setPicker("mood")}
                        />
                    </View>

                    <Section title={t("track.tags")} style={{ marginTop: 14, marginBottom: 0 }}>
                        <View style={styles.wrap}>
                            {userTags.map((tag) => (
                                <Chip
                                    key={`u${tag}`}
                                    label={tag}
                                    selected
                                    onRemove={() => setUserTags(userTags.filter((x) => x !== tag))}
                                />
                            ))}
                            {activeAi.map((tag) => (
                                <Chip
                                    key={`a${tag}`}
                                    label={label(tag)}
                                    onRemove={() => setRemovedTags([...removedTags, tag])}
                                />
                            ))}
                            {showRemoved &&
                                removedAi.map((tag) => (
                                    <Chip
                                        key={`r${tag}`}
                                        label={label(tag)}
                                        icon="plus"
                                        tone="muted"
                                        onPress={() =>
                                            setRemovedTags(
                                                removedTags.filter(
                                                    (r) => r.toLowerCase() !== tag.toLowerCase()
                                                )
                                            )
                                        }
                                    />
                                ))}
                        </View>
                        {removedAi.length > 0 && (
                            <Pressable
                                accessibilityRole="button"
                                onPress={() => setShowRemoved(!showRemoved)}
                                hitSlop={8}
                            >
                                <Text style={{ color: theme.textMuted, fontSize: 13 }}>
                                    {showRemoved
                                        ? t("edit.hideRemoved")
                                        : t("edit.showRemoved", { n: removedAi.length })}
                                </Text>
                            </Pressable>
                        )}
                        <View style={styles.row}>
                            <TextInput
                                value={newTag}
                                onChangeText={setNewTag}
                                placeholder={t("edit.tagPlaceholder")}
                                placeholderTextColor={theme.textPlaceholder}
                                onSubmitEditing={addTag}
                                returnKeyType="done"
                                accessibilityLabel={t("edit.tagPlaceholder")}
                                style={[
                                    styles.tagInput,
                                    {
                                        backgroundColor: theme.surface,
                                        color: theme.text,
                                        borderColor: theme.border,
                                    },
                                ]}
                            />
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={t("common.add")}
                                disabled={!newTag.trim()}
                                onPress={addTag}
                                style={[
                                    styles.addBtn,
                                    {
                                        backgroundColor: theme.accent,
                                        opacity: newTag.trim() ? 1 : 0.4,
                                    },
                                ]}
                            >
                                <MaterialCommunityIcons
                                    name="plus"
                                    size={22}
                                    color={theme.inverseText}
                                />
                            </Pressable>
                        </View>
                    </Section>

                    <View style={styles.fileRow}>
                        <View style={{ flex: 1, gap: 2 }}>
                            <Text style={{ color: theme.text, fontSize: 15 }}>
                                {t("edit.writeToFile")}
                            </Text>
                            {!writable && (
                                <Text style={{ color: theme.textSubtle, fontSize: 13 }}>
                                    {t("track.writeTagsMp3Only")}
                                </Text>
                            )}
                        </View>
                        <Toggle
                            label={t("edit.writeToFile")}
                            value={writeFile && writable}
                            disabled={!writable}
                            onChange={(on) => void toggleWriteFile(on)}
                        />
                    </View>

                    <AppButton
                        label={t("common.save")}
                        loading={saving}
                        onPress={() => void save()}
                        style={{ marginTop: 8 }}
                    />
                </ScrollView>
            </KeyboardAvoidingView>

            <OptionSheet
                visible={picker === "genre"}
                title={t("edit.genre")}
                options={genreOptions}
                value={genre}
                onPick={setGenre}
                onClose={() => setPicker(null)}
                allowCustom
            />
            <OptionSheet
                visible={picker === "mood"}
                title={t("edit.mood")}
                options={MOODS.map((m) => ({ value: m, label: label(m) }))}
                value={mood}
                onPick={setMood}
                onClose={() => setPicker(null)}
            />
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
    row: { flexDirection: "row", gap: 12, alignItems: "flex-end" },
    select: {
        height: 48,
        borderRadius: 12,
        borderWidth: 1,
        paddingLeft: 14,
        paddingRight: 10,
        flexDirection: "row",
        alignItems: "center",
    },
    wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    tagInput: {
        flex: 1,
        height: 48,
        borderRadius: 12,
        borderWidth: 1,
        paddingHorizontal: 14,
        fontSize: 16,
    },
    addBtn: {
        width: 48,
        height: 48,
        borderRadius: 12,
        alignItems: "center",
        justifyContent: "center",
    },
    fileRow: { flexDirection: "row", alignItems: "center", minHeight: 52, marginTop: 6 },
});
