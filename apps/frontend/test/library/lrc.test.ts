import { activeLineIndex, parseLrc } from "../../src/library/lrc";

describe("parseLrc", () => {
    it("reads timestamps with hundredths, milliseconds or none", () => {
        expect(parseLrc("[00:12.30] Far away\n[01:02.345]This ship\n[02:03] Starlight")).toEqual([
            { timeMs: 12_300, text: "Far away" },
            { timeMs: 62_345, text: "This ship" },
            { timeMs: 123_000, text: "Starlight" },
        ]);
    });

    it("expands repeated lines, skips metadata and sorts by time", () => {
        expect(parseLrc("[ar:Muse]\n[00:20.00][00:05.00] Chorus\n[00:10.00] Verse")).toEqual([
            { timeMs: 5_000, text: "Chorus" },
            { timeMs: 10_000, text: "Verse" },
            { timeMs: 20_000, text: "Chorus" },
        ]);
    });

    it("keeps empty timed lines as breaks and applies the offset tag", () => {
        expect(parseLrc("[offset:500]\n[00:02.00] a\n[00:04.00]")).toEqual([
            { timeMs: 1_500, text: "a" },
            { timeMs: 3_500, text: "" },
        ]);
    });

    it("returns nothing for plain text", () => {
        expect(parseLrc("just words\nno times")).toEqual([]);
        expect(parseLrc(undefined)).toEqual([]);
    });
});

describe("activeLineIndex", () => {
    const lines = parseLrc("[00:01.00] a\n[00:03.00] b\n[00:05.00] c");
    it("finds the line being sung", () => {
        expect(activeLineIndex(lines, 0)).toBe(-1);
        expect(activeLineIndex(lines, 1_000)).toBe(0);
        expect(activeLineIndex(lines, 4_999)).toBe(1);
        expect(activeLineIndex(lines, 60_000)).toBe(2);
        expect(activeLineIndex([], 1_000)).toBe(-1);
    });
});
