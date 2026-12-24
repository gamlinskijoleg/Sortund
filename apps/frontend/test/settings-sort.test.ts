import { useSettingsStore } from "../src/store/useSettingsStore";

const mockKv = new Map<string, string | null>();
jest.mock("../src/data/db", () => ({
    kvGet: (key: string) => mockKv.get(key) ?? null,
    kvSet: (key: string, value: string | null) => mockKv.set(key, value),
}));

beforeEach(() => {
    mockKv.clear();
    useSettingsStore.setState({ sortKey: "addedAt", sortDir: "desc" });
});

test("library is sorted newest first until the user picks another order", () => {
    useSettingsStore.getState().load();
    expect(useSettingsStore.getState()).toMatchObject({ sortKey: "addedAt", sortDir: "desc" });
});

test("a chosen order survives a restart", () => {
    useSettingsStore.getState().setSort("title", "asc");
    useSettingsStore.setState({ sortKey: "addedAt", sortDir: "desc" });
    useSettingsStore.getState().load();
    expect(useSettingsStore.getState()).toMatchObject({ sortKey: "title", sortDir: "asc" });
});

test("a stored order that is no longer valid falls back to the default", () => {
    mockKv.set("settings.sortKey", "rating");
    mockKv.set("settings.sortDir", "asc");
    useSettingsStore.getState().load();
    expect(useSettingsStore.getState()).toMatchObject({ sortKey: "addedAt", sortDir: "desc" });
});
