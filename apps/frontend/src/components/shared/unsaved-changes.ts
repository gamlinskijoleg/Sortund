import { usePreventRemove } from "expo-router";
import { useCallback, useEffect, useRef, type RefObject } from "react";
import { Alert } from "react-native";
import { useT } from "../../i18n";

/**
 * Asks before leaving a form with unsaved changes (header ✕, system back, swipe):
 * save, discard or keep editing.
 *
 * `saveRef` points to the screen's save, which navigates away itself and must call the returned
 * `allowLeave` right before navigating so the prompt does not fire again. A ref (filled in an
 * effect) lets the save use `allowLeave` without a circular dependency between the two.
 */
export function useUnsavedChangesPrompt(
    dirty: boolean,
    saveRef: RefObject<(() => void) | null>
): () => void {
    const t = useT();
    const disableRef = useRef<() => void>(() => undefined);
    const disable = usePreventRemove(dirty, ({ repeat }) => {
        Alert.alert(t("unsaved.title"), t("unsaved.message"), [
            { text: t("unsaved.keepEditing"), style: "cancel" },
            {
                text: t("unsaved.discard"),
                style: "destructive",
                onPress: () => {
                    disableRef.current();
                    repeat();
                },
            },
            { text: t("common.save"), onPress: () => saveRef.current?.() },
        ]);
    });
    useEffect(() => {
        disableRef.current = disable;
    }, [disable]);
    return useCallback(() => disableRef.current(), []);
}
