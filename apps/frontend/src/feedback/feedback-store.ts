import { create } from "zustand";

/**
 * In-app replacements for `Alert.alert`: a short toast for outcomes ("added", "failed") and a
 * dialog in the app's theme for questions. Both are plain functions, so code outside React
 * components (tag writing, the player) can use them too. `FeedbackHost` renders them.
 */

export type ToastTone = "info" | "success" | "error";

export type Toast = { id: number; text: string; tone: ToastTone };

export type DialogButton = {
    label: string;
    /** "cancel" also runs on the back button and a tap outside the dialog. */
    style?: "default" | "cancel" | "destructive";
    onPress?: () => void;
};

export type Dialog = {
    id: number;
    title: string;
    message?: string;
    /** Empty: a single OK button that only closes the dialog. */
    buttons: DialogButton[];
};

interface FeedbackState {
    toast: Toast | null;
    /** Dialogs wait in line; the first one is shown. */
    dialogs: Dialog[];
}

export const useFeedbackStore = create<FeedbackState>(() => ({ toast: null, dialogs: [] }));

let nextId = 1;

const MIN_TOAST_MS = 2500;
const MAX_TOAST_MS = 7000;
const MS_PER_CHAR = 45;

/** How long a toast stays: long enough to read it, short enough not to block the screen. */
export function toastDuration(text: string): number {
    return Math.min(MAX_TOAST_MS, Math.max(MIN_TOAST_MS, 1200 + text.length * MS_PER_CHAR));
}

/** Shows a toast; a newer one replaces the one on screen. */
export function showToast(text: string, tone: ToastTone = "info"): number {
    const id = nextId++;
    useFeedbackStore.setState({ toast: { id, text, tone } });
    return id;
}

/** Hides the toast `id` (a newer toast is left alone). */
export function hideToast(id: number): void {
    const { toast } = useFeedbackStore.getState();
    if (toast?.id === id) useFeedbackStore.setState({ toast: null });
}

export function showDialog(dialog: Omit<Dialog, "id" | "buttons"> & { buttons?: DialogButton[] }) {
    const id = nextId++;
    useFeedbackStore.setState((s) => ({
        dialogs: [
            ...s.dialogs,
            { id, title: dialog.title, message: dialog.message, buttons: dialog.buttons ?? [] },
        ],
    }));
    return id;
}

/** Closes the dialog `id` and runs the chosen button's action (if any) after it is removed. */
export function closeDialog(id: number, button?: DialogButton): void {
    useFeedbackStore.setState((s) => ({ dialogs: s.dialogs.filter((d) => d.id !== id) }));
    button?.onPress?.();
}

/** The button the back gesture and a tap outside choose: the "cancel" one, if the dialog has it. */
export function cancelButton(dialog: Dialog): DialogButton | undefined {
    return dialog.buttons.find((b) => b.style === "cancel");
}
