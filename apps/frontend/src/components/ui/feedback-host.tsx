import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { useEffect } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { FadeInDown, FadeOutDown } from "react-native-reanimated";

import {
    cancelButton,
    closeDialog,
    hideToast,
    toastDuration,
    useFeedbackStore,
    type Dialog,
    type Toast,
} from "../../feedback/feedback-store";
import { useT } from "../../i18n";
import { useAppTheme } from "../../theme/app-theme";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useUiStore } from "../../store/useUiStore";
import { useBottomOverlayOffset } from "../music/mini-player";
import type { IconName } from "./primitives";

const TONE_ICON: Record<Toast["tone"], IconName> = {
    info: "information-outline",
    success: "check-circle-outline",
    error: "alert-circle-outline",
};

function ToastLayer({ toast }: { toast: Toast | null }) {
    const theme = useAppTheme();
    const bottom = useBottomOverlayOffset();
    const insets = useSafeAreaInsets();
    // The full player has its controls at the bottom; there the toast shows under its header.
    const playerExpanded = useUiStore((s) => s.playerExpanded);
    const position = playerExpanded ? { top: insets.top + 64 } : { bottom };

    useEffect(() => {
        if (!toast) return;
        const timer = setTimeout(() => hideToast(toast.id), toastDuration(toast.text));
        return () => clearTimeout(timer);
    }, [toast]);

    // Keep the positioning View mounted so FadeOutDown plays when `toast` clears.
    return (
        <View pointerEvents="box-none" style={[styles.toastLayer, position]}>
            {toast && (
                <Animated.View
                    key={toast.id}
                    entering={FadeInDown.duration(180)}
                    exiting={FadeOutDown.duration(160)}
                    accessibilityRole={toast.tone === "error" ? "alert" : undefined}
                    accessibilityLiveRegion="polite"
                    style={[
                        styles.toast,
                        { backgroundColor: theme.accent, shadowColor: theme.shadow },
                    ]}
                >
                    <Pressable onPress={() => hideToast(toast.id)} style={styles.toastRow}>
                        <MaterialCommunityIcons
                            name={TONE_ICON[toast.tone]}
                            size={20}
                            color={theme.inverseText}
                        />
                        <Text style={[styles.toastText, { color: theme.inverseText }]}>
                            {toast.text}
                        </Text>
                    </Pressable>
                </Animated.View>
            )}
        </View>
    );
}

function DialogView({ dialog }: { dialog: Dialog }) {
    const theme = useAppTheme();
    const t = useT();
    const buttons = dialog.buttons.length > 0 ? dialog.buttons : [{ label: t("common.ok") }];
    const dismiss = () => closeDialog(dialog.id, cancelButton(dialog));

    return (
        <Modal
            visible
            transparent
            animationType="fade"
            onRequestClose={dismiss}
            statusBarTranslucent
        >
            <Pressable
                accessibilityLabel={t("common.close")}
                style={[StyleSheet.absoluteFill, { backgroundColor: theme.overlay }]}
                onPress={dismiss}
            />
            <View pointerEvents="box-none" style={styles.dialogLayer}>
                <View
                    accessibilityRole="alert"
                    style={[
                        styles.dialog,
                        { backgroundColor: theme.elevated, borderColor: theme.surfaceStrong },
                    ]}
                >
                    <Text style={[styles.dialogTitle, { color: theme.text }]}>{dialog.title}</Text>
                    {dialog.message ? (
                        <Text style={[styles.dialogMessage, { color: theme.textMuted }]}>
                            {dialog.message}
                        </Text>
                    ) : null}
                    <View style={styles.dialogButtons}>
                        {buttons.map((button) => {
                            const primary = button.style !== "cancel";
                            return (
                                <Pressable
                                    key={button.label}
                                    accessibilityRole="button"
                                    accessibilityLabel={button.label}
                                    onPress={() => closeDialog(dialog.id, button)}
                                    style={({ pressed }) => [
                                        styles.dialogButton,
                                        pressed && { backgroundColor: theme.surfaceStrong },
                                    ]}
                                >
                                    <Text
                                        style={{
                                            color: primary ? theme.text : theme.textMuted,
                                            fontSize: 15,
                                            fontWeight:
                                                button.style === "destructive" ? "800" : "600",
                                        }}
                                    >
                                        {button.label}
                                    </Text>
                                </Pressable>
                            );
                        })}
                    </View>
                </View>
            </View>
        </Modal>
    );
}

/** Renders the current toast and the first waiting dialog (see feedback-store). */
export function FeedbackHost() {
    const toast = useFeedbackStore((s) => s.toast);
    const dialog = useFeedbackStore((s) => s.dialogs[0]);
    return (
        <>
            <ToastLayer toast={toast} />
            {dialog && <DialogView key={dialog.id} dialog={dialog} />}
        </>
    );
}

const styles = StyleSheet.create({
    toastLayer: { position: "absolute", left: 12, right: 12, alignItems: "center" },
    toast: {
        width: "100%",
        maxWidth: 520,
        borderRadius: 16,
        shadowOpacity: 0.2,
        shadowRadius: 12,
        shadowOffset: { width: 0, height: 4 },
        elevation: 6,
    },
    toastRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: 16,
        paddingVertical: 12,
    },
    toastText: { flexShrink: 1, fontSize: 14, lineHeight: 20, fontWeight: "600" },
    dialogLayer: { flex: 1, justifyContent: "center", paddingHorizontal: 28 },
    dialog: {
        alignSelf: "center",
        width: "100%",
        maxWidth: 420,
        borderRadius: 22,
        borderWidth: StyleSheet.hairlineWidth,
        paddingTop: 22,
        paddingHorizontal: 22,
        paddingBottom: 10,
        gap: 10,
    },
    dialogTitle: { fontSize: 18, fontWeight: "800" },
    dialogMessage: { fontSize: 15, lineHeight: 21 },
    dialogButtons: {
        flexDirection: "row",
        flexWrap: "wrap",
        justifyContent: "flex-end",
        gap: 4,
        marginTop: 6,
    },
    dialogButton: { paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12 },
});
