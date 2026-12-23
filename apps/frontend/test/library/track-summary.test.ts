import { summaryChips, trackSubline } from "../../src/library/track-summary";

describe("summaryChips", () => {
    it("lists confident AI labels in a fixed order, then tempo and key", () => {
        const chips = summaryChips({
            tagDetails: [
                { label: "nostalgia", category: "theme", confidence: 0.86 },
                { label: "rock", category: "genre", confidence: 0.9 },
                { label: "aggressive", category: "mood", confidence: 0.31 },
                { label: "male vocal", category: "vocal", confidence: 0.55 },
                { label: "struggle", category: "theme", confidence: 0.88 },
            ],
            bpm: 124.6,
            musicalKey: "G# minor",
        });
        expect(chips.map((c) => c.text)).toEqual([
            "rock",
            "male vocal",
            "struggle",
            "nostalgia",
            "125 BPM",
            "G# minor",
        ]);
        // Genres go through the value dictionary like the filters (unknown ones stay as they are).
        expect(chips.find((c) => c.text === "rock")?.translate).toBe(true);
        expect(chips.find((c) => c.text === "125 BPM")?.translate).toBe(false);
        expect(chips.find((c) => c.text === "struggle")?.translate).toBe(true);
    });

    it("falls back to the file's genre and mood and skips removed labels", () => {
        const chips = summaryChips({
            genre: "jazz",
            mood: "calm",
            tagDetails: [{ label: "sad", category: "mood", confidence: 0.9 }],
            removedTags: ["SAD"],
        });
        expect(chips.map((c) => c.text)).toEqual(["jazz"]);
    });

    it("does not repeat a value", () => {
        const chips = summaryChips({
            tagDetails: [
                { label: "rock", category: "genre", confidence: 0.9 },
                { label: "Rock", category: "theme", confidence: 0.5 },
            ],
        });
        expect(chips.map((c) => c.text)).toEqual(["rock"]);
    });
});

describe("trackSubline", () => {
    it("puts album, year and duration on one line", () => {
        expect(
            trackSubline({ album: "Black Holes and Revelations", year: 2006, duration: 244_000 })
        ).toBe("Black Holes and Revelations, 2006 (4:04)");
    });

    it("leaves out what is unknown", () => {
        expect(trackSubline({ duration: 225_000 })).toBe("3:45");
        expect(trackSubline({ album: "AM", duration: 0 })).toBe("AM");
        expect(trackSubline({ date: "1999", duration: 0 })).toBe("1999");
    });
});
