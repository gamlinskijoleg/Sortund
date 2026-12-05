import type { MusicTrack, SmartCondition, SmartRules } from "../../src/data/types";
import { evaluateSmartPlaylist, matchesCondition } from "../../src/library/smart";

const t = (over: Partial<MusicTrack>): MusicTrack => ({
    assetId: over.assetId ?? Math.random().toString(),
    sourceUri: `file:///music/${over.assetId}.mp3`,
    title: "Song",
    artist: "Artist",
    color: "#000",
    duration: 180000,
    ...over,
});

const ids = (tracks: MusicTrack[]) => tracks.map((x) => x.assetId);
const rules = (match: "all" | "any", ...conditions: SmartCondition[]): SmartRules => ({
    match: "all",
    groups: [{ match, conditions }],
});

const lib = [
    t({ assetId: "rock", genre: "rock", year: 1990, bpm: 127.8, tags: ["guitar"] }),
    t({ assetId: "pop", genre: "pop", year: 2015, bpm: 100.2, tags: ["dance"] }),
    t({ assetId: "bare" }),
];

describe("smart playlist conditions", () => {
    it("compares BPM as it is displayed (rounded)", () => {
        expect(matchesCondition(lib[0]!, { field: "bpm", op: "is", value: 128 })).toBe(true);
        expect(matchesCondition(lib[1]!, { field: "bpm", op: "lte", value: 100 })).toBe(true);
    });

    it("ignores conditions whose value is not set yet (shown as “not set”)", () => {
        // An unset "contains" matched every tagged track; an unset number (0) matched every year.
        expect(
            ids(
                evaluateSmartPlaylist(
                    lib,
                    rules(
                        "any",
                        { field: "genre", op: "is", value: "rock" },
                        { field: "tag", op: "contains", value: "" }
                    )
                )
            )
        ).toEqual(["rock"]);
        expect(
            ids(
                evaluateSmartPlaylist(
                    lib,
                    rules(
                        "all",
                        { field: "genre", op: "is", value: "pop" },
                        { field: "year", op: "gte", value: 0 }
                    )
                )
            )
        ).toEqual(["pop"]);
    });

    it("matches nothing when no condition is set", () => {
        expect(
            evaluateSmartPlaylist(lib, rules("all", { field: "genre", op: "isNot", value: "" }))
        ).toEqual([]);
    });

    it("treats a missing upper bound of “between” as open and accepts reversed bounds", () => {
        expect(
            ids(
                evaluateSmartPlaylist(
                    lib,
                    rules("all", { field: "year", op: "between", value: 2000 })
                )
            )
        ).toEqual(["pop"]);
        expect(
            ids(
                evaluateSmartPlaylist(
                    lib,
                    rules("all", { field: "year", op: "between", value: 2020, value2: 2010 })
                )
            )
        ).toEqual(["pop"]);
    });

    it("text conditions are case-insensitive", () => {
        const track = t({ artist: "Kalush Orchestra", genre: "R&B" });
        expect(
            matchesCondition(track, { field: "artist", op: "is", value: "KALUSH orchestra" })
        ).toBe(true);
        expect(matchesCondition(track, { field: "genre", op: "contains", value: "r&" })).toBe(true);
        expect(matchesCondition(track, { field: "genre", op: "isNot", value: "r&b" })).toBe(false);
    });

    it("favourite is / is not", () => {
        const fav = t({ isFavourite: true });
        expect(matchesCondition(fav, { field: "favourite", op: "is", value: true })).toBe(true);
        expect(matchesCondition(fav, { field: "favourite", op: "is", value: false })).toBe(false);
        expect(matchesCondition(lib[2]!, { field: "favourite", op: "is", value: false })).toBe(
            true
        );
    });
});
