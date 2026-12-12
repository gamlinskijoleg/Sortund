import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from "react-native";
import { AppScreen } from "../app-screen";
import {
    AppButton,
    Card,
    EmptyState,
    IconButton,
    SectionLabel,
    Sheet,
    TopBar,
    type IconName,
} from "../ui/primitives";
import { useBottomSpace } from "../music/mini-player";
import { ApiError, NetworkError } from "../../api/client";
import { authApi, type DeviceSession, type DeviceSessionList } from "../../api/endpoints";
import { useT } from "../../i18n";
import { formatDateTime } from "../../i18n/format";
import { hoursUntil, lastSeen } from "../../session/devices";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useAppTheme } from "../../theme/app-theme";
import { log } from "../../utils/logger";
import { showToast } from "../../feedback/feedback-store";

type Confirm = { kind: "one"; session: DeviceSession } | { kind: "all" };

function deviceIcon(type: string | null): IconName {
    if (type === "tablet") return "tablet";
    if (type === "desktop") return "laptop";
    return "cellphone";
}

function DeviceIcon({ type }: { type: string | null }) {
    const theme = useAppTheme();
    return (
        <View style={[styles.deviceIcon, { backgroundColor: theme.accentSoft }]}>
            <MaterialCommunityIcons name={deviceIcon(type)} size={22} color={theme.text} />
        </View>
    );
}

/** Signed-in devices: other sessions can be ended from a session older than 24 h. */
export default function DevicesScreen() {
    const t = useT();
    const theme = useAppTheme();
    const bottomSpace = useBottomSpace();
    const language = useSettingsStore((s) => s.language);
    const [list, setList] = useState<DeviceSessionList | null>(null);
    const [failed, setFailed] = useState(false);
    const [confirm, setConfirm] = useState<Confirm | null>(null);
    const [busy, setBusy] = useState(false);
    const [now, setNow] = useState(() => Date.now());

    const load = useCallback(async () => {
        try {
            setList(await authApi.sessions());
            setNow(Date.now());
            setFailed(false);
        } catch (error) {
            log.warn("Loading sessions failed", error);
            setFailed(true);
        }
    }, []);

    useEffect(() => {
        let active = true;
        authApi
            .sessions()
            .then((loaded) => {
                if (!active) return;
                setList(loaded);
                setNow(Date.now());
            })
            .catch((error: unknown) => {
                log.warn("Loading sessions failed", error);
                if (active) setFailed(true);
            });
        return () => {
            active = false;
        };
    }, []);

    const deviceName = (s: DeviceSession) => s.deviceModel ?? t("devices.unknown");
    const seenLabel = (s: DeviceSession) => {
        const seen = lastSeen(s.lastUsedAt, now);
        if (seen.unit === "now") return t("devices.seenNow");
        if (seen.unit === "minutes") return t("devices.seenMinutes", { n: seen.n });
        if (seen.unit === "hours") return t("devices.seenHours", { n: seen.n });
        if (seen.unit === "date") return formatDateTime(seen.ms, language).split(",")[0] ?? "";
        return t("devices.seenDays", { n: seen.n });
    };

    const end = async (target: Confirm) => {
        setBusy(true);
        try {
            if (target.kind === "one") await authApi.endSession(target.session.id);
            else await authApi.endOtherSessions();
        } catch (error) {
            // SESSION_TOO_NEW: the list below shows the waiting time after the reload.
            if (!(error instanceof ApiError && error.code === "SESSION_TOO_NEW")) {
                showToast(
                    t(error instanceof NetworkError ? "auth.network" : "auth.serverError"),
                    "error"
                );
            }
        } finally {
            setBusy(false);
            setConfirm(null);
            void load();
        }
    };

    const current = list?.sessions.find((s) => s.current);
    const others = list?.sessions.filter((s) => !s.current) ?? [];
    const waitHours = list ? hoursUntil(list.manageableFrom, now) : 0;
    const locked = waitHours > 0;

    return (
        <AppScreen>
            <View style={{ paddingHorizontal: 8 }}>
                <TopBar title={t("devices.title")} />
            </View>
            {!list ? (
                <View style={styles.center}>
                    {failed ? (
                        <AppButton
                            variant="secondary"
                            label={t("common.retry")}
                            onPress={() => void load()}
                        />
                    ) : (
                        <ActivityIndicator color={theme.text} />
                    )}
                </View>
            ) : (
                <ScrollView
                    showsVerticalScrollIndicator={false}
                    contentContainerStyle={{
                        padding: 16,
                        paddingTop: 8,
                        paddingBottom: bottomSpace,
                        gap: 10,
                    }}
                >
                    {locked && (
                        <View
                            accessibilityRole="text"
                            style={[styles.banner, { backgroundColor: theme.surfaceStrong }]}
                        >
                            <MaterialCommunityIcons
                                name="lock-outline"
                                size={22}
                                color={theme.text}
                            />
                            <View style={{ flex: 1, gap: 4 }}>
                                <Text
                                    style={{ color: theme.text, fontSize: 15, fontWeight: "600" }}
                                >
                                    {t("devices.lockedTitle", { n: waitHours })}
                                </Text>
                                <Text style={{ color: theme.textMuted, fontSize: 13 }}>
                                    {t("devices.lockedFrom", {
                                        date: formatDateTime(
                                            Date.parse(list.manageableFrom),
                                            language
                                        ),
                                    })}
                                </Text>
                            </View>
                        </View>
                    )}

                    {current && (
                        <>
                            <View style={styles.label}>
                                <SectionLabel>{t("devices.thisDevice")}</SectionLabel>
                            </View>
                            <Card style={styles.row}>
                                <DeviceIcon type={current.deviceType} />
                                <View style={{ flex: 1, gap: 3 }}>
                                    <Text
                                        style={[styles.name, { color: theme.text }]}
                                        numberOfLines={1}
                                    >
                                        {deviceName(current)}
                                    </Text>
                                    {current.deviceOs && (
                                        <Text style={{ color: theme.textMuted, fontSize: 13 }}>
                                            {current.deviceOs}
                                        </Text>
                                    )}
                                </View>
                                <View style={[styles.online, { backgroundColor: theme.accent }]}>
                                    <Text
                                        style={{
                                            color: theme.inverseText,
                                            fontSize: 12,
                                            fontWeight: "600",
                                        }}
                                    >
                                        {t("devices.online")}
                                    </Text>
                                </View>
                            </Card>
                        </>
                    )}

                    <View style={[styles.label, { marginTop: 18 }]}>
                        <SectionLabel>{t("devices.others")}</SectionLabel>
                    </View>
                    {others.length === 0 ? (
                        <EmptyState icon="cellphone-check" text={t("devices.noOthers")} />
                    ) : (
                        <>
                            <Card>
                                {others.map((s, i) => (
                                    <View
                                        key={s.id}
                                        style={[
                                            styles.row,
                                            i > 0 && {
                                                borderTopWidth: StyleSheet.hairlineWidth,
                                                borderTopColor: theme.border,
                                            },
                                        ]}
                                    >
                                        <DeviceIcon type={s.deviceType} />
                                        <View style={{ flex: 1, gap: 3 }}>
                                            <Text
                                                style={[styles.name, { color: theme.text }]}
                                                numberOfLines={1}
                                            >
                                                {deviceName(s)}
                                            </Text>
                                            {s.deviceOs && (
                                                <Text
                                                    style={{ color: theme.textMuted, fontSize: 13 }}
                                                    numberOfLines={1}
                                                >
                                                    {s.deviceOs}
                                                </Text>
                                            )}
                                        </View>
                                        <Text style={{ color: theme.textMuted, fontSize: 13 }}>
                                            {seenLabel(s)}
                                        </Text>
                                        <IconButton
                                            icon="logout"
                                            size={20}
                                            label={`${t("devices.end")}, ${deviceName(s)}`}
                                            disabled={locked}
                                            onPress={() => setConfirm({ kind: "one", session: s })}
                                            style={{ backgroundColor: theme.accentSoft }}
                                        />
                                    </View>
                                ))}
                            </Card>
                            <AppButton
                                icon={locked ? "lock-outline" : "logout"}
                                label={t("devices.endAll")}
                                disabled={locked}
                                onPress={() => setConfirm({ kind: "all" })}
                                style={{ marginTop: 6 }}
                            />
                        </>
                    )}
                </ScrollView>
            )}

            <Sheet
                visible={confirm !== null}
                onClose={() => setConfirm(null)}
                title={
                    // The device name alone: a longer question would not fit the one-line title.
                    confirm?.kind === "one" ? deviceName(confirm.session) : t("devices.confirmAll")
                }
            >
                <View style={{ gap: 8, paddingTop: 8 }}>
                    <AppButton
                        label={confirm?.kind === "one" ? t("devices.end") : t("devices.endAll")}
                        loading={busy}
                        onPress={() => {
                            if (confirm) void end(confirm);
                        }}
                    />
                    <AppButton
                        variant="ghost"
                        label={t("common.cancel")}
                        onPress={() => setConfirm(null)}
                    />
                </View>
            </Sheet>
        </AppScreen>
    );
}

const styles = StyleSheet.create({
    center: { flex: 1, alignItems: "center", justifyContent: "center" },
    label: { paddingHorizontal: 4 },
    banner: { flexDirection: "row", gap: 12, padding: 16, borderRadius: 20 },
    row: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14 },
    deviceIcon: {
        width: 44,
        height: 44,
        borderRadius: 14,
        alignItems: "center",
        justifyContent: "center",
    },
    name: { fontSize: 16, fontWeight: "600" },
    online: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12 },
});
