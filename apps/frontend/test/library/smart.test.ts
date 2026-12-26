import type { MusicTrack, SmartCondition, SmartRules } from "../../src/data/types";
import {
    conditionRange,
    evaluateSmartPlaylist,
    isConditionSet,
    matchesCondition,
    parsePlaylistLimit,
    rangeCondition,
} from "../../src/library/smart";
import { withLibraryValues } from "../../src/library/taxonomy";

const t = (over: Partial<MusicTrack>): MusicTrack => ({
    assetId: over.assetId ?? Math.random().toString(),
    sourceUri: `file:///music/${over.assetId}.mp3`,
    title: "Song",
    artist: "Artist",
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

describe("year/BPM ranges", () => {
    it("turns a range into the narrowest condition", () => {
        expect(rangeCondition("year", 1990, 1999)).toEqual({
            field: "year",
            op: "between",
            value: 1990,
            value2: 1999,
        });
        expect(rangeCondition("bpm", 2000, 1990)).toMatchObject({ value: 1990, value2: 2000 });
        expect(rangeCondition("bpm", 120, undefined)).toEqual({
            field: "bpm",
            op: "gte",
            value: 120,
        });
        expect(rangeCondition("bpm", undefined, 90)).toEqual({
            field: "bpm",
            op: "lte",
            value: 90,
        });
        expect(isConditionSet(rangeCondition("year", undefined, undefined))).toBe(false);
    });

    it("reads any stored numeric condition back as a range", () => {
        expect(conditionRange({ field: "year", op: "between", value: 1990, value2: 1999 })).toEqual(
            {
                from: 1990,
                to: 1999,
            }
        );
        expect(conditionRange({ field: "bpm", op: "gte", value: 120 })).toEqual({ from: 120 });
        expect(conditionRange({ field: "bpm", op: "lte", value: 90 })).toEqual({ to: 90 });
        expect(conditionRange({ field: "year", op: "is", value: 2006 })).toEqual({
            from: 2006,
            to: 2006,
        });
    });
});

describe("withLibraryValues", () => {
    it("keeps taxonomy order and adds unknown library values once", () => {
        expect(withLibraryValues(["rock", "pop"], ["Rock", "shoegaze", "shoegaze"])).toEqual([
            "rock",
            "pop",
            "shoegaze",
        ]);
    });
});

describe("parsePlaylistLimit", () => {
    it("parses only positive integers and returns undefined for empty or invalid input", () => {
        expect(parsePlaylistLimit("")).toBeUndefined();
        expect(parsePlaylistLimit("   ")).toBeUndefined();
        expect(parsePlaylistLimit("0")).toBeUndefined();
        expect(parsePlaylistLimit("-5")).toBeUndefined();
        expect(parsePlaylistLimit("abc")).toBeUndefined();
        expect(parsePlaylistLimit("12.5")).toBeUndefined();
        expect(parsePlaylistLimit("25")).toBe(25);
        expect(parsePlaylistLimit(" 100 ")).toBe(100);
    });
});
