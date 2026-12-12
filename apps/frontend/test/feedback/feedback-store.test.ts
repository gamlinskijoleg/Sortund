import {
    cancelButton,
    closeDialog,
    hideToast,
    showDialog,
    showToast,
    toastDuration,
    useFeedbackStore,
    type Dialog,
} from "../../src/feedback/feedback-store";

function dialogAt(index: number): Dialog {
    const dialog = useFeedbackStore.getState().dialogs[index];
    if (!dialog) throw new Error(`no dialog at ${index}`);
    return dialog;
}

beforeEach(() => {
    useFeedbackStore.setState({ toast: null, dialogs: [] });
});

describe("toasts", () => {
    it("a newer toast replaces the shown one", () => {
        showToast("first");
        const second = showToast("second", "error");
        expect(useFeedbackStore.getState().toast).toEqual({
            id: second,
            text: "second",
            tone: "error",
        });
    });

    it("hiding an older toast leaves the newer one on screen", () => {
        const first = showToast("first");
        showToast("second");
        hideToast(first);
        expect(useFeedbackStore.getState().toast?.text).toBe("second");
    });

    it("hides the toast by its id", () => {
        const id = showToast("done", "success");
        hideToast(id);
        expect(useFeedbackStore.getState().toast).toBeNull();
    });

    it("stays longer for longer text, within limits", () => {
        expect(toastDuration("Done")).toBe(2500);
        expect(toastDuration("x".repeat(60))).toBeGreaterThan(2500);
        expect(toastDuration("x".repeat(1000))).toBe(7000);
    });
});

describe("dialogs", () => {
    it("queues dialogs and shows them in order", () => {
        const first = showDialog({ title: "One" });
        showDialog({ title: "Two", message: "Second" });
        expect(useFeedbackStore.getState().dialogs.map((d) => d.title)).toEqual(["One", "Two"]);

        closeDialog(first);
        expect(useFeedbackStore.getState().dialogs.map((d) => d.title)).toEqual(["Two"]);
    });

    it("runs the chosen button after the dialog is closed", () => {
        const seen: number[] = [];
        const onPress = jest.fn(() => {
            seen.push(useFeedbackStore.getState().dialogs.length);
        });
        const id = showDialog({ title: "Delete", buttons: [{ label: "Delete", onPress }] });
        closeDialog(id, dialogAt(0).buttons[0]);
        expect(onPress).toHaveBeenCalledTimes(1);
        // A follow-up dialog opened by the action is not removed with this one.
        expect(seen).toEqual([0]);
    });

    it("back and a tap outside choose the cancel button, or nothing", () => {
        showDialog({
            title: "Leave?",
            buttons: [
                { label: "Discard", style: "destructive" },
                { label: "Keep editing", style: "cancel" },
            ],
        });
        showDialog({ title: "Info" });
        expect(cancelButton(dialogAt(0))?.label).toBe("Keep editing");
        expect(cancelButton(dialogAt(1))).toBeUndefined();
    });
});
