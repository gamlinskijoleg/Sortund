import type { MusicTrack, SortDir, SortKey } from "../data/types";
import { trackYear } from "./track-utils";

export type LibraryFilters = {
    genres: string[];
    moods: string[];
    languages: string[];
    themes: string[];
    keys: string[];
    yearFrom?: number;
    yearTo?: number;
    bpmFrom?: number;
    bpmTo?: number;
};

export const emptyFilters: LibraryFilters = {
    genres: [],
    moods: [],
    languages: [],
    themes: [],
    keys: [],
};

export function activeFilterCount(f: LibraryFilters): number {
    return (
        f.genres.length +
        f.moods.length +
        f.languages.length +
        f.themes.length +
        f.keys.length +
        (f.yearFrom != null || f.yearTo != null ? 1 : 0) +
        (f.bpmFrom != null || f.bpmTo != null ? 1 : 0)
    );
}

/**
 * Locale-aware text order (Ukrainian letters in alphabet order, "Track 2" before "Track 10").
 * One shared collator: Hermes creates a new one for every `localeCompare` call, which made
 * sorting a large library take seconds.
 */
const collator = new Intl.Collator(undefined, { numeric: true });
export const compareText = (a: string, b: string) => collator.compare(a, b);

/**
 * Lenient search form of a text: lower case, no diacritics (é → e, ї → і, й → и), one apostrophe
 * character and ґ → г, so "beyonce", "киів" or "пам'ять" find "Beyoncé", "Київ" and "Пам’ять".
 * NFKD also makes text stored decomposed (NFD) equal to what a keyboard types (NFC).
 */
export function foldText(value: string): string {
    return value
        .replace(/[’ʼ‘`´]/g, "'")
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/ґ/g, "г");
}

/** Folded search text per track object (tracks are immutable; new objects replace old ones). */
const searchTexts = new WeakMap<MusicTrack, string>();

function searchText(track: MusicTrack): string {
    let text = searchTexts.get(track);
    if (text === undefined) {
        const fields = [track.title, track.artist, track.album, track.genre, track.mood];
        text = foldText([...fields, ...(track.tags ?? [])].filter(Boolean).join("\n"));
        searchTexts.set(track, text);
    }
    return text;
}

/** Full-text search over title, artist, album, genre, mood and tags; every word must match (REQ 35). */
export function searchTracks(tracks: MusicTrack[], query: string): MusicTrack[] {
    const words = foldText(query).split(/\s+/).filter(Boolean);
    if (words.length === 0) return tracks;
    return tracks.filter((track) => {
        const text = searchText(track);
        return words.every((w) => text.includes(w));
    });
}

function inSet(value: string | undefined, selected: string[]): boolean {
    if (selected.length === 0) return true;
    if (!value) return false;
    const v = value.toLowerCase();
    return selected.some((s) => s.toLowerCase() === v);
}

function anyInSet(values: string[] | undefined, selected: string[]): boolean {
    if (selected.length === 0) return true;
    return (values ?? []).some((v) => inSet(v, selected));
}

/** True when `value` lies within the bounds; a missing bound is open, reversed bounds are swapped. */
export function inRange(value: number | undefined, from?: number, to?: number): boolean {
    if (from == null && to == null) return true;
    if (value == null) return false;
    const [lo, hi] = from != null && to != null && from > to ? [to, from] : [from, to];
    return (lo == null || value >= lo) && (hi == null || value <= hi);
}

/** Tempo as the app shows it ("128 BPM"), so filters and rules agree with what the user sees. */
export function roundedBpm(track: Pick<MusicTrack, "bpm">): number | undefined {
    return track.bpm ? Math.round(track.bpm) : undefined;
}

/** Combined filters: values inside one group are OR-ed, groups are AND-ed (REQ 36). */
export function applyFilters(tracks: MusicTrack[], f: LibraryFilters): MusicTrack[] {
    if (activeFilterCount(f) === 0) return tracks;
    return tracks.filter(
        (t) =>
            inSet(t.genre, f.genres) &&
            inSet(t.mood, f.moods) &&
            inSet(t.language, f.languages) &&
            anyInSet(t.themes, f.themes) &&
            inSet(t.musicalKey, f.keys) &&
            inRange(trackYear(t), f.yearFrom, f.yearTo) &&
            inRange(roundedBpm(t), f.bpmFrom, f.bpmTo)
    );
}

function sortValue(track: MusicTrack, key: SortKey): string | number | undefined {
    switch (key) {
        case "title":
            return track.title || undefined;
        case "artist":
            return track.artist || undefined;
        case "year":
            return trackYear(track);
        case "addedAt":
            return track.addedAt;
        case "bpm":
            return track.bpm;
    }
}

function compareValues(a: string | number | undefined, b: string | number | undefined): number {
    if (a == null || b == null) return 0;
    return typeof a === "string" && typeof b === "string"
        ? compareText(a, b)
        : (a as number) - (b as number);
}

/** Sorting (REQ 37). Tracks without a value always go last; ties are ordered by title. */
export function sortTracks(tracks: MusicTrack[], key: SortKey, dir: SortDir): MusicTrack[] {
    const factor = dir === "asc" ? 1 : -1;
    // Each value is computed once per track instead of twice per comparison.
    return tracks
        .map((track) => ({ track, value: sortValue(track, key) }))
        .sort(
            (a, b) =>
                Number(a.value == null) - Number(b.value == null) ||
                compareValues(a.value, b.value) * factor ||
                compareText(a.track.title, b.track.title)
        )
        .map((x) => x.track);
}

export type Facet = { value: string; count: number };

export type Facets = {
    genres: Facet[];
    moods: Facet[];
    languages: Facet[];
    themes: Facet[];
    keys: Facet[];
    years: { min?: number; max?: number };
    bpm: { min?: number; max?: number };
};

/**
 * Distinct values with counts, most frequent first. Values that differ only in case are one
 * facet (spelled as first seen), because filters and rules compare case-insensitively.
 */
export function countValues(values: (string | undefined)[]): Facet[] {
    const byKey = new Map<string, Facet>();
    for (const value of values) {
        if (!value) continue;
        const key = value.toLowerCase();
        const facet = byKey.get(key);
        if (facet) facet.count++;
        else byKey.set(key, { value, count: 1 });
    }
    return [...byKey.values()].sort((a, b) => b.count - a.count || compareText(a.value, b.value));
}

function bounds(values: (number | undefined)[]): { min?: number; max?: number } {
    let min: number | undefined;
    let max: number | undefined;
    for (const v of values) {
        if (!v) continue;
        if (min === undefined || v < min) min = v;
        if (max === undefined || v > max) max = v;
    }
    return min === undefined ? {} : { min, max };
}

/** Values available for filtering, with counts. */
export function collectFacets(tracks: MusicTrack[]): Facets {
    return {
        genres: countValues(tracks.map((t) => t.genre)),
        moods: countValues(tracks.map((t) => t.mood)),
        languages: countValues(tracks.map((t) => t.language)),
        themes: countValues(tracks.flatMap((t) => t.themes ?? [])),
        keys: countValues(tracks.map((t) => t.musicalKey)),
        years: bounds(tracks.map(trackYear)),
        bpm: bounds(tracks.map(roundedBpm)),
    };
}
