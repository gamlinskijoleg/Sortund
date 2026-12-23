/**
 * Whose data the device holds after a sign-in: nobody's or the same account's is synced at once,
 * another account's only after the user chose to add it or to start clean.
 */
import { useFeedbackStore, closeDialog } from "../../src/feedback/feedback-store";
import { syncAfterSignIn } from "../../src/sync/library-owner";

const mockKv = new Map<string, string>();
const mockCalls: string[] = [];
const mockAuth: { userId: string | null } = { userId: null };

jest.mock("@/utils/logger", () => ({ log: { warn: jest.fn() } }));
jest.mock("../../src/i18n", () => ({ t: (key: string) => key }));
jest.mock("../../src/data/db", () => ({
    kvGet: (key: string) => mockKv.get(key) ?? null,
    kvSet: (key: string, value: string) => mockKv.set(key, value),
    clearAccountData: () => mockCalls.push("clear"),
}));
jest.mock("../../src/data/music", () => ({ refreshLibrary: () => mockCalls.push("refresh") }));
jest.mock("../../src/store/usePlaylistStore", () => ({
    usePlaylistStore: { getState: () => ({ load: () => mockCalls.push("playlists") }) },
}));
jest.mock("../../src/store/useAuthStore", () => ({
    useAuthStore: {
        getState: () => ({ user: mockAuth.userId ? { id: mockAuth.userId } : null }),
    },
}));
jest.mock("../../src/sync/sync", () => ({
    syncNow: () => {
        mockCalls.push("sync");
        return Promise.resolve();
    },
}));

const dialog = () => useFeedbackStore.getState().dialogs[0];

/** Presses the dialog button labelled with the translation key `key`. */
function press(key: string) {
    const shown = dialog();
    const button = shown?.buttons.find((b) => b.label === key);
    if (!shown || !button) throw new Error(`No dialog button ${key}`);
    closeDialog(shown.id, button);
}

beforeEach(() => {
    mockKv.clear();
    mockCalls.length = 0;
    useFeedbackStore.setState({ dialogs: [] });
});

function signIn(userId: string) {
    mockAuth.userId = userId;
    syncAfterSignIn(userId);
}

it("syncs data nobody owns into the first account without asking", () => {
    signIn("a");

    expect(dialog()).toBeUndefined();
    expect(mockCalls).toEqual(["sync"]);
    expect(mockKv.get("sync.accountId")).toBe("a");
});

it("syncs the same account's data without asking", () => {
    mockKv.set("sync.accountId", "a");

    signIn("a");

    expect(dialog()).toBeUndefined();
    expect(mockCalls).toEqual(["sync"]);
});

it("asks before another account's data is synced, and adds it on Add", () => {
    mockKv.set("sync.accountId", "a");

    signIn("b");
    expect(mockCalls).toEqual([]);
    press("sync.otherAccount.keep");

    expect(mockCalls).toEqual(["sync"]);
    expect(mockKv.get("sync.accountId")).toBe("b");
});

it("clears the previous account's data before the sync on Start clean", () => {
    mockKv.set("sync.accountId", "a");

    signIn("b");
    press("sync.otherAccount.clean");

    expect(mockCalls).toEqual(["clear", "refresh", "playlists", "sync"]);
    expect(mockKv.get("sync.accountId")).toBe("b");
});

it("does nothing when the account changed while the question was on screen", () => {
    mockKv.set("sync.accountId", "a");
    signIn("b");

    mockAuth.userId = null; // signed out meanwhile
    press("sync.otherAccount.clean");

    expect(mockCalls).toEqual([]);
    expect(mockKv.get("sync.accountId")).toBe("a");
});
