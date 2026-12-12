import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { router, useFocusEffect } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, {
    cancelAnimation,
    Easing,
    useAnimatedStyle,
    useSharedValue,
    withRepeat,
    withTiming,
} from "react-native-reanimated";
import { AppScreen } from "../app-screen";
import { Card, CountPill, ListRow, TopBar } from "../ui/primitives";
import { useBottomSpace } from "../music/mini-player";
import { Avatar } from "./avatar";
import { NetworkError } from "../../api/client";
import { authApi } from "../../api/endpoints";
import { useT } from "../../i18n";
import { formatDateTime } from "../../i18n/format";
import { useAuthStore } from "../../store/useAuthStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { syncNow, useLastSync } from "../../sync/sync";
import { useAppTheme } from "../../theme/app-theme";
import { log } from "../../utils/logger";
import { showToast } from "../../feedback/feedback-store";

function SpinningIcon({ spinning }: { spinning: boolean }) {
    const theme = useAppTheme();
    const rotation = useSharedValue(0);
    useEffect(() => {
        if (spinning) {
            rotation.value = 0;
            rotation.value = withRepeat(
                withTiming(360, { duration: 900, easing: Easing.linear }),
                -1
            );
        } else {
            cancelAnimation(rotation);
            rotation.value = withTiming(0, { duration: 200 });
        }
    }, [spinning, rotation]);
    const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${rotation.value}deg` }] }));
    return (
        <Animated.View style={style}>
            <MaterialCommunityIcons name="sync" size={21} color={theme.text} />
        </Animated.View>
    );
}

/** Account: sync, signed-in devices and sign-out. */
export default function AccountScreen() {
    const t = useT();
    const theme = useAppTheme();
    const bottomSpace = useBottomSpace();
    const language = useSettingsStore((s) => s.language);
    const user = useAuthStore((s) => s.user);
    const status = useAuthStore((s) => s.status);
    const lastSync = useLastSync();
    const [syncing, setSyncing] = useState(false);
    const [sessionCount, setSessionCount] = useState<number | null>(null);

    // Signed out (here or because the session ended elsewhere): nothing to show.
    useEffect(() => {
        if (status === "signedOut") router.back();
    }, [status]);

    useFocusEffect(
        useCallback(() => {
            let active = true;
            authApi
                .sessions()
                .then((list) => {
                    if (active) setSessionCount(list.sessions.length);
                })
                .catch((error: unknown) => log.warn("Loading sessions failed", error));
            return () => {
                active = false;
            };
        }, [])
    );

    const sync = async () => {
        setSyncing(true);
        try {
            await syncNow();
        } catch (error) {
            showToast(
                t(error instanceof NetworkError ? "auth.network" : "auth.serverError"),
                "error"
            );
        } finally {
            setSyncing(false);
        }
    };

    return (
        <AppScreen>
            <View style={{ paddingHorizontal: 8 }}>
                <TopBar title={t("settings.account")} />
            </View>
            <ScrollView
                showsVerticalScrollIndicator={false}
                contentContainerStyle={{
                    flexGrow: 1,
                    padding: 16,
                    paddingTop: 8,
                    paddingBottom: bottomSpace,
                }}
            >
                <View style={styles.header}>
                    <Avatar email={user?.email} size={84} />
                    <Text
                        style={{ color: theme.text, fontSize: 18, fontWeight: "600" }}
                        numberOfLines={1}
                    >
                        {user?.email}
                    </Text>
                </View>

                <Card>
                    <ListRow
                        first
                        title={t("settings.syncNow")}
                        subtitle={
                            syncing
                                ? t("settings.syncing")
                                : t("settings.lastSync", {
                                      date: lastSync
                                          ? formatDateTime(lastSync, language)
                                          : t("settings.never"),
                                  })
                        }
                        right={<SpinningIcon spinning={syncing} />}
                        onPress={() => void sync()}
                        disabled={syncing}
                    />
                    <ListRow
                        icon="cellphone-link"
                        title={t("devices.title")}
                        subtitle={
                            sessionCount === null
                                ? undefined
                                : t("account.activeSessions", { n: sessionCount })
                        }
                        right={sessionCount === null ? undefined : <CountPill n={sessionCount} />}
                        chevron
                        onPress={() => router.push("/devices")}
                    />
                </Card>

                <View style={{ flex: 1, minHeight: 32 }} />

                <Pressable
                    accessibilityRole="button"
                    onPress={() => void useAuthStore.getState().logout()}
                    style={({ pressed }) => [
                        styles.signOut,
                        { backgroundColor: pressed ? theme.surfaceStrong : theme.surface },
                    ]}
                >
                    <MaterialCommunityIcons name="logout" size={20} color={theme.text} />
                    <Text style={{ color: theme.text, fontSize: 16, fontWeight: "600" }}>
                        {t("account.signOut")}
                    </Text>
                </Pressable>
            </ScrollView>
        </AppScreen>
    );
}

const styles = StyleSheet.create({
    header: { alignItems: "center", gap: 12, paddingTop: 16, paddingBottom: 28 },
    signOut: {
        minHeight: 56,
        borderRadius: 20,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 10,
    },
});
