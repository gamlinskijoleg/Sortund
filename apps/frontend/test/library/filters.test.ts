import type { MusicTrack } from "../../src/data/types";
import {
    applyFilters,
    collectFacets,
    emptyFilters,
    searchTracks,
    sortTracks,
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
        });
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
