import { mergePlaylistKeys } from "../../src/sync/merge";

describe("mergePlaylistKeys", () => {
    it("keeps extra keys at their position after the preceding local key", () => {
        expect(mergePlaylistKeys(["a", "b"], ["a", "x", "b", "y"], new Set(["x", "y"]))).toEqual([
            "a",
            "x",
            "b",
            "y",
        ]);
    });

    it("puts extra keys before the first local key at the start", () => {
        expect(mergePlaylistKeys(["a"], ["x", "a"], new Set(["x"]))).toEqual(["x", "a"]);
    });

    it("follows the local order and skips keys removed locally as anchors", () => {
        // "b" was removed on this device: "x" moves to the previous remaining key.
        expect(mergePlaylistKeys(["c", "a"], ["a", "b", "x", "c"], new Set(["x"]))).toEqual([
            "c",
            "a",
            "x",
        ]);
    });

    it("drops keys that are not extra and not local, and never duplicates", () => {
        expect(mergePlaylistKeys(["a"], ["a", "gone", "a"], new Set(["a"]))).toEqual(["a"]);
    });
});
