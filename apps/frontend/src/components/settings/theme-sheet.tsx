import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Sheet } from "../ui/primitives";
import { useT } from "../../i18n";
import { useSettingsStore, type ThemeMode } from "../../store/useSettingsStore";
import { PALETTES, useAppTheme, type AppTheme } from "../../theme/app-theme";

const MODES: ThemeMode[] = ["light", "dark", "system"];

/** Miniature screen drawn in the colours of one palette. */
function MiniScreen({ palette }: { palette: AppTheme }) {
    return (
        <View style={[styles.miniBody, { backgroundColor: palette.background }]}>
            <View style={[styles.miniBar, { backgroundColor: palette.surfaceStrong }]} />
            <View style={[styles.miniCard, { backgroundColor: palette.surface }]} />
            <View style={[styles.miniCard, { backgroundColor: palette.surface }]} />
        </View>
    );
}

function Preview({ mode }: { mode: ThemeMode }) {
    const theme = useAppTheme();
    return (
        <View style={[styles.preview, { borderColor: theme.surfaceStrong }]}>
            {mode === "system" ? (
                <View style={{ flex: 1, flexDirection: "row" }}>
                    <View style={{ flex: 1, backgroundColor: PALETTES.light.background }} />
                    <View style={{ flex: 1, backgroundColor: PALETTES.dark.background }} />
                </View>
            ) : (
                <MiniScreen palette={PALETTES[mode]} />
            )}
        </View>
    );
}

/** Theme picker (REQ 65): light, dark or following the system. */
export function ThemeSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
    const t = useT();
    const theme = useAppTheme();
    const current = useSettingsStore((s) => s.themeMode);
    return (
        <Sheet visible={visible} onClose={onClose} title={t("settings.theme")}>
            <View accessibilityRole="radiogroup" style={styles.grid}>
                {MODES.map((mode) => {
                    const active = mode === current;
                    return (
                        <Pressable
                            key={mode}
                            accessibilityRole="radio"
                            accessibilityState={{ checked: active }}
                            onPress={() => {
                                useSettingsStore.getState().setThemeMode(mode);
                                onClose();
                            }}
                            style={({ pressed }) => [
                                styles.tile,
                                {
                                    backgroundColor: pressed ? theme.surfaceStrong : theme.surface,
                                    borderColor: active ? theme.text : "transparent",
                                },
                            ]}
                        >
                            <Preview mode={mode} />
                            <Text
                                style={{
                                    color: theme.text,
                                    fontSize: 15,
                                    fontWeight: active ? "600" : "500",
                                }}
                            >
                                {t(`settings.theme.${mode}`)}
                            </Text>
                        </Pressable>
                    );
                })}
            </View>
        </Sheet>
    );
}

const styles = StyleSheet.create({
    grid: { flexDirection: "row", gap: 10 },
    tile: {
        flex: 1,
        alignItems: "center",
        gap: 10,
        padding: 12,
        borderRadius: 18,
        borderWidth: 2,
    },
    preview: { width: 64, height: 96, borderRadius: 12, borderWidth: 1, overflow: "hidden" },
    miniBody: { flex: 1, padding: 8, gap: 6 },
    miniBar: { height: 8, borderRadius: 4 },
    miniCard: { height: 18, borderRadius: 5 },
});
