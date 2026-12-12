import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { router } from "expo-router";
import React, { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { AppScreen } from "../app-screen";
import {
    AppButton,
    Card,
    ConfidenceBar,
    IconButton,
    ListRow,
    SectionLabel,
    Sheet,
    TopBar,
} from "../ui/primitives";
import { useBottomSpace } from "../music/mini-player";
import { Avatar } from "./avatar";
import { ThemeSheet } from "./theme-sheet";
import { rescanLibrary } from "../../data/music";
import { useT } from "../../i18n";
import { formatDateTime } from "../../i18n/format";
import { useAuthStore } from "../../store/useAuthStore";
import { usePlayerStore } from "../../store/usePlayerStore";
import { scanFraction, useScanStore } from "../../store/useScanStore";
import { useSettingsStore, type Language } from "../../store/useSettingsStore";
import { useLastSync } from "../../sync/sync";
import { useAppTheme } from "../../theme/app-theme";
import { installedVersion, useUpdateStore } from "../../updates/updater";

const LANGUAGE_NAMES: Record<Language, string> = { uk: "Українська", en: "English" };

/**
 * Settings: the account entry, appearance, library rescan and updates.
 * Sync, devices and sign-out live on the account screen.
 */
export default function SettingsScreen() {
    const bottomSpace = useBottomSpace();
    const t = useT();
    const theme = useAppTheme();
    const language = useSettingsStore((s) => s.language);
    const themeMode = useSettingsStore((s) => s.themeMode);
    const user = useAuthStore((s) => s.user);
    const status = useAuthStore((s) => s.status);
    const trackCount = usePlayerStore((s) => s.libraryTracks.length);
    const scanProgress = useScanStore((s) => s.progress);
    const updateChecking = useUpdateStore((s) => s.status === "checking");
    const lastSync = useLastSync();
    const [sheet, setSheet] = useState<"theme" | "language" | "library" | null>(null);
    const [rescanNote, setRescanNote] = useState<string | null>(null);
    const closeSheet = () => setSheet(null);

    // The note (with a spinner) stays exactly as long as the scan runs.
    const rescan = (full: boolean) => {
        setSheet(null);
        if (rescanNote) return;
        setRescanNote(t(full ? "settings.scanningAll" : "settings.scanningNew"));
        void rescanLibrary(full).finally(() => setRescanNote(null));
    };

    const signedIn = status === "signedIn";
    const themeLabel = t(`settings.theme.${themeMode}`);

    return (
        <AppScreen>
            <View style={{ paddingHorizontal: 8 }}>
                <TopBar title={t("settings.title")} />
            </View>
            <ScrollView
                showsVerticalScrollIndicator={false}
                contentContainerStyle={{
                    padding: 16,
                    paddingTop: 8,
                    paddingBottom: bottomSpace,
                    gap: 26,
                }}
            >
                {signedIn ? (
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${t("settings.account")}, ${user?.email ?? ""}`}
                        onPress={() => router.push("/account")}
                        style={({ pressed }) => [
                            styles.account,
                            { backgroundColor: pressed ? theme.surfaceStrong : theme.surface },
                        ]}
                    >
                        <Avatar email={user?.email} size={52} />
                        <View style={{ flex: 1, gap: 3 }}>
                            <Text
                                style={{ color: theme.text, fontSize: 15, fontWeight: "600" }}
                                numberOfLines={1}
                            >
                                {user?.email}
                            </Text>
                            <Text style={{ color: theme.textMuted, fontSize: 13 }}>
                                {lastSync
                                    ? t("settings.syncedAt", {
                                          date: formatDateTime(lastSync, language),
                                      })
                                    : t("settings.notSynced")}
                            </Text>
                        </View>
                        <MaterialCommunityIcons
                            name="chevron-right"
                            size={20}
                            color={theme.textSubtle}
                        />
                    </Pressable>
                ) : (
                    <Card style={{ padding: 16, gap: 10 }}>
                        <Text style={{ color: theme.textMuted, fontSize: 14, marginBottom: 4 }}>
                            {t("settings.signInHint")}
                        </Text>
                        <AppButton
                            label={t("auth.login")}
                            onPress={() => router.push("/auth/login")}
                        />
                        <AppButton
                            variant="secondary"
                            label={t("auth.register")}
                            onPress={() => router.push("/auth/register")}
                        />
                    </Card>
                )}

                <View style={{ gap: 10 }}>
                    <SectionLabel>{t("settings.appearance")}</SectionLabel>
                    <Card>
                        <ListRow
                            first
                            icon="theme-light-dark"
                            title={t("settings.theme")}
                            value={themeLabel}
                            chevron
                            onPress={() => setSheet("theme")}
                        />
                        <ListRow
                            icon="web"
                            title={t("settings.language")}
                            value={LANGUAGE_NAMES[language]}
                            chevron
                            onPress={() => setSheet("language")}
                        />
                    </Card>
                </View>

                <View style={{ gap: 10 }}>
                    <SectionLabel>{t("settings.library")}</SectionLabel>
                    <Card>
                        <ListRow
                            first
                            icon="folder-refresh-outline"
                            title={t("settings.rescan")}
                            subtitle={rescanNote ?? t("settings.trackCount", { n: trackCount })}
                            onPress={() => rescan(false)}
                            disabled={!!rescanNote}
                            right={
                                rescanNote ? (
                                    <ActivityIndicator color={theme.text} />
                                ) : (
                                    <IconButton
                                        icon="dots-horizontal"
                                        label={t("settings.rescanMore")}
                                        onPress={() => setSheet("library")}
                                    />
                                )
                            }
                        />
                        {scanProgress && (
                            <View style={styles.scanProgress}>
                                <ConfidenceBar value={scanFraction(scanProgress)} />
                                <Text style={{ color: theme.textMuted, fontSize: 12 }}>
                                    {scanProgress.total > 0
                                        ? t("settings.scanProgress", {
                                              done: scanProgress.done,
                                              total: scanProgress.total,
                                              percent: Math.round(scanFraction(scanProgress) * 100),
                                          })
                                        : t("settings.scanListing")}
                                </Text>
                            </View>
                        )}
                    </Card>
                </View>

                <View style={{ gap: 10 }}>
                    <SectionLabel>{t("settings.app")}</SectionLabel>
                    <Card>
                        <ListRow
                            first
                            icon="cellphone-arrow-down"
                            title={t("update.check")}
                            value={installedVersion().name}
                            right={
                                updateChecking ? (
                                    <ActivityIndicator color={theme.text} />
                                ) : undefined
                            }
                            onPress={() => void useUpdateStore.getState().check({ manual: true })}
                            disabled={updateChecking}
                        />
                    </Card>
                </View>
            </ScrollView>

            <ThemeSheet visible={sheet === "theme"} onClose={closeSheet} />

            <Sheet
                visible={sheet === "language"}
                onClose={closeSheet}
                title={t("settings.language")}
            >
                <Card>
                    {(["uk", "en"] as const).map((code, i) => (
                        <ListRow
                            key={code}
                            first={i === 0}
                            title={LANGUAGE_NAMES[code]}
                            right={
                                code === language ? (
                                    <MaterialCommunityIcons
                                        name="check"
                                        size={20}
                                        color={theme.text}
                                    />
                                ) : undefined
                            }
                            onPress={() => {
                                useSettingsStore.getState().setLanguage(code);
                                closeSheet();
                            }}
                        />
                    ))}
                </Card>
            </Sheet>

            <Sheet visible={sheet === "library"} onClose={closeSheet} title={t("settings.rescan")}>
                <Card>
                    <ListRow
                        first
                        icon="lightning-bolt-outline"
                        title={t("settings.rescanQuick")}
                        subtitle={t("settings.rescanQuickHint")}
                        onPress={() => rescan(false)}
                    />
                    <ListRow
                        icon="refresh"
                        title={t("settings.rescanFull")}
                        subtitle={t("settings.rescanFullHint")}
                        onPress={() => rescan(true)}
                    />
                </Card>
            </Sheet>
        </AppScreen>
    );
}

const styles = StyleSheet.create({
    account: {
        flexDirection: "row",
        alignItems: "center",
        gap: 14,
        padding: 16,
        borderRadius: 20,
    },
    scanProgress: { gap: 6, paddingHorizontal: 16, paddingBottom: 14 },
});
