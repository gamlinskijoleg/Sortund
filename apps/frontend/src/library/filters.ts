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

/** Full-text search over title, artist, album, genre, mood and tags; every word must match. */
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

/** Combined filters: values inside one group are OR-ed, groups are AND-ed. */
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
    if (typeof a === "number" && typeof b === "number") return a - b;
    return compareText(String(a), String(b));
}

/** Sorting. Tracks without a value always go last; ties are ordered by title. */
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
    /** Decades present in the library, oldest first. */
    decades: BucketFacet[];
    /** Tempo presets that have tracks, slowest first. */
    tempos: BucketFacet[];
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
        decades: bucketCounts(tracks.map(trackYear), decadeBuckets(tracks.map(trackYear))),
        tempos: bucketCounts(tracks.map(roundedBpm), TEMPO_BUCKETS),
    };
}

/** A numeric filter range; a missing bound is open. */
export type NumberRange = { from?: number; to?: number };

/** A preset range shown as one chip (a decade, a tempo class). */
export type Bucket = { id: string; from?: number; to?: number };
export type BucketFacet = Bucket & { count: number };

/** Tempo classes in rounded BPM; the ends are open. */
export const TEMPO_BUCKETS: Bucket[] = [
    { id: "slow", to: 89 },
    { id: "medium", from: 90, to: 119 },
    { id: "fast", from: 120, to: 149 },
    { id: "veryFast", from: 150 },
];

const low = (r: NumberRange) => r.from ?? -Infinity;
const high = (r: NumberRange) => r.to ?? Infinity;
const isSet = (r: NumberRange) => r.from != null || r.to != null;
const finite = (v: number) => (Number.isFinite(v) ? v : undefined);
const toRange = (lo: number, hi: number): NumberRange => ({ from: finite(lo), to: finite(hi) });
const bucketRange = (b: Bucket): NumberRange => ({ from: b.from, to: b.to });

/** One bucket per decade that has a year, oldest first (id is the decade's first year). */
export function decadeBuckets(years: (number | undefined)[]): Bucket[] {
    const decades = new Set<number>();
    for (const y of years) if (y) decades.add(Math.floor(y / 10) * 10);
    return [...decades].sort((a, b) => a - b).map((d) => ({ id: String(d), from: d, to: d + 9 }));
}

/** Buckets with the number of values inside each; empty buckets are left out. */
export function bucketCounts(values: (number | undefined)[], buckets: Bucket[]): BucketFacet[] {
    return buckets
        .map((b) => ({
            ...b,
            count: values.filter((v) => v != null && inRange(v, b.from, b.to)).length,
        }))
        .filter((b) => b.count > 0);
}

/** Ids of the buckets lying wholly inside the range (none when the range is not set). */
export function bucketsInRange(range: NumberRange, buckets: Bucket[]): string[] {
    if (!isSet(range)) return [];
    return buckets.filter((b) => low(b) >= low(range) && high(b) <= high(range)).map((b) => b.id);
}

/** True when the range is set but is not exactly a run of buckets (typed by hand). */
export function isCustomRange(range: NumberRange, buckets: Bucket[]): boolean {
    if (!isSet(range)) return false;
    const inside = buckets.filter((b) => bucketsInRange(range, buckets).includes(b.id));
    if (inside.length === 0) return true;
    const lo = Math.min(...inside.map(low));
    const hi = Math.max(...inside.map(high));
    return lo !== low(range) || hi !== high(range);
}

/**
 * Range after tapping a bucket chip. Chips select a continuous run: a new chip widens the range
 * to include it, an end chip of the run shrinks it, a chip in the middle keeps only that chip.
 * A hand-typed range is replaced by the tapped bucket.
 */
export function toggleBucket(range: NumberRange, id: string, buckets: Bucket[]): NumberRange {
    const bucket = buckets.find((b) => b.id === id);
    if (!bucket) return range;
    if (!isSet(range) || isCustomRange(range, buckets)) return bucketRange(bucket);
    const selectedIds = bucketsInRange(range, buckets);
    const selected = buckets
        .filter((b) => selectedIds.includes(b.id))
        .sort((a, b) => low(a) - low(b));
    if (!selectedIds.includes(id)) {
        return toRange(Math.min(low(range), low(bucket)), Math.max(high(range), high(bucket)));
    }
    if (selected.length === 1) return {};
    const first = selected[0];
    const last = selected[selected.length - 1];
    const second = selected[1];
    const beforeLast = selected[selected.length - 2];
    if (first && second && first.id === id) return toRange(low(second), high(range));
    if (last && beforeLast && last.id === id) return toRange(low(range), high(beforeLast));
    return bucketRange(bucket);
}
