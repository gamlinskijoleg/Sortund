import type { MusicTrack } from "../../src/data/types";
import {
    applyFilters,
    bucketsInRange,
    collectFacets,
    decadeBuckets,
    emptyFilters,
    isCustomRange,
    searchTracks,
    sortTracks,
    TEMPO_BUCKETS,
    toggleBucket,
} from "../../src/library/filters";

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
const matchesQuery = (track: MusicTrack, query: string) =>
    searchTracks([track], query).length === 1;

describe("search", () => {
    it("ignores diacritics", () => {
        expect(matchesQuery(t({ artist: "Beyoncé" }), "beyonce")).toBe(true);
        expect(matchesQuery(t({ artist: "Motörhead" }), "motorhead")).toBe(true);
    });

    it("finds text stored in decomposed form (NFD) by the composed query a keyboard types", () => {
        expect(matchesQuery(t({ title: "Café del Mar" }), "café")).toBe(true);
        expect(matchesQuery(t({ title: "Київ" }), "київ")).toBe(true);
    });

    it("is lenient with Ukrainian letters and apostrophes", () => {
        // ї/і and й/и are often typed interchangeably; apostrophes come in several code points.
        expect(matchesQuery(t({ title: "Київ" }), "киів")).toBe(true);
        expect(matchesQuery(t({ title: "Пам’ять" }), "пам'ять")).toBe(true);
        expect(matchesQuery(t({ title: "Пам'ять" }), "памʼять")).toBe(true);
        expect(matchesQuery(t({ title: "Ґорґани" }), "горгани")).toBe(true);
    });

    it("matches every word in any field, case-insensitively", () => {
        const track = t({ title: "Стефанія", artist: "Kalush Orchestra", tags: ["Folk rap"] });
        expect(matchesQuery(track, "СТЕФАНІЯ kalush")).toBe(true);
        expect(matchesQuery(track, "  folk   RAP ")).toBe(true);
        expect(matchesQuery(track, "kalush jazz")).toBe(false);
    });

    it("returns the same list for an empty query", () => {
        const lib = [t({}), t({})];
        expect(searchTracks(lib, "   ")).toBe(lib);
    });
});

describe("filters", () => {
    it("accepts a range typed in reverse order", () => {
        const lib = [t({ assetId: "a", year: 1995 }), t({ assetId: "b", year: 2021 })];
        expect(ids(applyFilters(lib, { ...emptyFilters, yearFrom: 2000, yearTo: 1990 }))).toEqual([
            "a",
        ]);
    });

    it("compares BPM as it is displayed (rounded)", () => {
        const lib = [t({ assetId: "a", bpm: 128.3 }), t({ assetId: "b", bpm: 119.6 })];
        expect(ids(applyFilters(lib, { ...emptyFilters, bpmFrom: 120, bpmTo: 128 }))).toEqual([
            "a",
            "b",
        ]);
    });

    it("tracks without the filtered value are excluded", () => {
        const lib = [t({ assetId: "a", year: 1995 }), t({ assetId: "b" })];
        expect(ids(applyFilters(lib, { ...emptyFilters, yearFrom: 1900 }))).toEqual(["a"]);
        expect(ids(applyFilters(lib, { ...emptyFilters, genres: ["rock"] }))).toEqual([]);
    });
});

describe("facets", () => {
    it("groups values that differ only in case, like the filter does", () => {
        const lib = [
            t({ genre: "rock" }),
            t({ genre: "Rock" }),
            t({ genre: "rock" }),
            t({ genre: "jazz" }),
        ];
        const facets = collectFacets(lib);
        expect(facets.genres).toEqual([
            { value: "rock", count: 3 },
            { value: "jazz", count: 1 },
        ]);
        expect(applyFilters(lib, { ...emptyFilters, genres: ["rock"] })).toHaveLength(3);
    });

    it("rounds the BPM range like the track card", () => {
        expect(collectFacets([t({ bpm: 89.6 }), t({ bpm: 140.4 })]).bpm).toEqual({
            min: 90,
            max: 140,
        });
    });

    it("is empty for an empty library", () => {
        expect(collectFacets([])).toEqual({
            genres: [],
            moods: [],
            languages: [],
            themes: [],
            keys: [],
            years: {},
            bpm: {},
            decades: [],
            tempos: [],
        });
    });

    it("counts decades and tempo classes", () => {
        const f = collectFacets([
            t({ year: 1994, bpm: 80 }),
            t({ year: 1999, bpm: 128.4 }),
            t({ year: 2012, bpm: 89.6 }),
        ]);
        expect(f.decades).toEqual([
            { id: "1990", from: 1990, to: 1999, count: 2 },
            { id: "2010", from: 2010, to: 2019, count: 1 },
        ]);
        // 89.6 rounds to 90, so it is "medium" like the track card shows it.
        expect(f.tempos.map((b) => [b.id, b.count])).toEqual([
            ["slow", 1],
            ["medium", 1],
            ["fast", 1],
        ]);
    });
});

describe("range presets", () => {
    const decades = decadeBuckets([1975, 1985, 1995, 2005]);

    it("selects a decade, widens to a run and shrinks from its ends", () => {
        let r = toggleBucket({}, "1980", decades);
        expect(r).toEqual({ from: 1980, to: 1989 });
        r = toggleBucket(r, "2000", decades);
        expect(r).toEqual({ from: 1980, to: 2009 });
        expect(bucketsInRange(r, decades)).toEqual(["1980", "1990", "2000"]);
        r = toggleBucket(r, "1980", decades);
        expect(r).toEqual({ from: 1990, to: 2009 });
        r = toggleBucket(r, "2000", decades);
        expect(r).toEqual({ from: 1990, to: 1999 });
        expect(toggleBucket(r, "1990", decades)).toEqual({});
    });

    it("keeps only the tapped chip from the middle of a run", () => {
        expect(toggleBucket({ from: 1970, to: 2009 }, "1990", decades)).toEqual({
            from: 1990,
            to: 1999,
        });
    });

    it("treats a hand-typed range as custom and replaces it on tap", () => {
        expect(isCustomRange({ from: 1985, to: 2003 }, decades)).toBe(true);
        expect(isCustomRange({ from: 1980, to: 1999 }, decades)).toBe(false);
        expect(isCustomRange({}, decades)).toBe(false);
        expect(toggleBucket({ from: 1985, to: 2003 }, "1970", decades)).toEqual({
            from: 1970,
            to: 1979,
        });
    });

    it("handles open-ended tempo classes", () => {
        let r = toggleBucket({}, "slow", TEMPO_BUCKETS);
        expect(r).toEqual({ to: 89 });
        r = toggleBucket(r, "medium", TEMPO_BUCKETS);
        expect(r).toEqual({ from: undefined, to: 119 });
        expect(bucketsInRange(r, TEMPO_BUCKETS)).toEqual(["slow", "medium"]);
        expect(toggleBucket({}, "veryFast", TEMPO_BUCKETS)).toEqual({ from: 150 });
        expect(isCustomRange({ from: 100 }, TEMPO_BUCKETS)).toBe(true);
    });
});

describe("sorting", () => {
    it("orders numbers in titles naturally", () => {
        const lib = [
            t({ assetId: "10", title: "Track 10" }),
            t({ assetId: "2", title: "Track 2" }),
            t({ assetId: "1", title: "track 1" }),
        ];
        expect(ids(sortTracks(lib, "title", "asc"))).toEqual(["1", "2", "10"]);
    });

    it("puts tracks without an artist last in both directions", () => {
        const lib = [
            t({ assetId: "none", artist: "" }),
            t({ assetId: "b", artist: "Beta" }),
            t({ assetId: "a", artist: "Alpha" }),
        ];
        expect(ids(sortTracks(lib, "artist", "asc"))).toEqual(["a", "b", "none"]);
        expect(ids(sortTracks(lib, "artist", "desc"))).toEqual(["b", "a", "none"]);
    });

    it("uses the Ukrainian alphabet order", () => {
        const lib = ["Я", "Ґ", "Є", "Г", "Ї", "І", "И", "Е"].map((title) =>
            t({ assetId: title, title })
        );
        expect(ids(sortTracks(lib, "title", "asc"))).toEqual([
            "Г",
            "Ґ",
            "Е",
            "Є",
            "И",
            "І",
            "Ї",
            "Я",
        ]);
    });

    it("breaks ties by title in both directions", () => {
        const lib = [
            t({ assetId: "c", title: "C", year: 2000 }),
            t({ assetId: "a", title: "A", year: 2000 }),
            t({ assetId: "z", title: "Z", year: 1990 }),
            t({ assetId: "b", title: "B", year: 2000 }),
        ];
        expect(ids(sortTracks(lib, "year", "asc"))).toEqual(["z", "a", "b", "c"]);
        expect(ids(sortTracks(lib, "year", "desc"))).toEqual(["a", "b", "c", "z"]);
    });

    it("keeps tracks without a value last in both directions", () => {
        const lib = [
            t({ assetId: "none" }),
            t({ assetId: "slow", bpm: 80 }),
            t({ assetId: "fast", bpm: 170 }),
        ];
        expect(ids(sortTracks(lib, "bpm", "asc"))).toEqual(["slow", "fast", "none"]);
        expect(ids(sortTracks(lib, "bpm", "desc"))).toEqual(["fast", "slow", "none"]);
    });

    it("does not modify the input", () => {
        const lib = [t({ assetId: "b", title: "B" }), t({ assetId: "a", title: "A" })];
        sortTracks(lib, "title", "asc");
        expect(ids(lib)).toEqual(["b", "a"]);
    });
});
