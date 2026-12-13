import type {
    MusicTrack,
    SmartCondition,
    SmartGroup,
    SmartRules,
    SortDir,
    SortKey,
} from "../data/types";
import { inRange, roundedBpm, sortTracks } from "./filters";
import { trackYear } from "./track-utils";

function textValues(track: MusicTrack, field: SmartCondition["field"]): string[] {
    switch (field) {
        case "genre":
            return track.genre ? [track.genre] : [];
        case "mood":
            return track.mood ? [track.mood] : [];
        case "language":
            return track.language ? [track.language] : [];
        case "theme":
            return track.themes ?? [];
        case "key":
            return track.musicalKey ? [track.musicalKey] : [];
        case "tag":
            return track.tags ?? [];
        case "artist":
            return track.artist ? [track.artist] : [];
        default:
            return [];
    }
}

function numberValue(track: MusicTrack, field: SmartCondition["field"]): number | undefined {
    if (field === "year") return trackYear(track);
    if (field === "bpm") return roundedBpm(track);
    return undefined;
}

/** A year or tempo bound; the editor stores 0 for an empty field. */
function bound(value: unknown): number | undefined {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Parses a smart playlist track limit; accepts only positive integers, otherwise undefined. */
export function parsePlaylistLimit(raw: string): number | undefined {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return undefined;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
}

/**
 * False for a condition whose value is not filled in yet (the editor shows "not set").
 * Such conditions are ignored instead of matching everything or nothing.
 */
export function isConditionSet(c: SmartCondition): boolean {
    if (c.field === "favourite") return true;
    if (c.field === "year" || c.field === "bpm") return bound(c.value) !== undefined;
    return String(c.value).trim() !== "";
}

export function matchesCondition(track: MusicTrack, c: SmartCondition): boolean {
    if (!isConditionSet(c)) return false;

    if (c.field === "favourite") {
        const want = c.value === true || c.value === "true";
        return c.op === "isNot" ? !!track.isFavourite !== want : !!track.isFavourite === want;
    }

    if (c.field === "year" || c.field === "bpm") {
        const v = numberValue(track, c.field);
        const a = bound(c.value)!;
        if (v == null) return false;
        switch (c.op) {
            case "is":
                return v === a;
            case "isNot":
                return v !== a;
            case "gte":
                return v >= a;
            case "lte":
                return v <= a;
            case "between":
                // An empty upper bound is open, like an empty field in the filter sheet.
                return inRange(v, a, bound(c.value2));
            default:
                return false;
        }
    }

    const wanted = String(c.value).trim().toLowerCase();
    const values = textValues(track, c.field).map((v) => v.toLowerCase());
    switch (c.op) {
        case "is":
            return values.includes(wanted);
        case "isNot":
            return !values.includes(wanted);
        case "contains":
            return values.some((v) => v.includes(wanted));
        default:
            return false;
    }
}

/** Groups with only the conditions that are filled in; groups left empty are dropped. */
function setGroups(rules: SmartRules): SmartGroup[] {
    return rules.groups
        .map((g) => ({ ...g, conditions: g.conditions.filter(isConditionSet) }))
        .filter((g) => g.conditions.length > 0);
}

/** True when at least one condition is filled in, i.e. the playlist can match something. */
export function hasSetConditions(rules: SmartRules): boolean {
    return setGroups(rules).length > 0;
}

function matchesGroup(track: MusicTrack, group: SmartGroup): boolean {
    return group.match === "all"
        ? group.conditions.every((c) => matchesCondition(track, c))
        : group.conditions.some((c) => matchesCondition(track, c));
}

/**
 * Smart playlist contents. Evaluated against the current library every time,
 * so the playlist updates itself when tracks are added or re-tagged. Without any filled-in
 * condition nothing matches.
 */
export function evaluateSmartPlaylist(
    tracks: MusicTrack[],
    rules: SmartRules,
    options: { sortBy?: SortKey; sortDir?: SortDir; limit?: number } = {}
): MusicTrack[] {
    const groups = setGroups(rules);
    if (groups.length === 0) return [];
    let result = tracks.filter((t) =>
        rules.match === "all"
            ? groups.every((g) => matchesGroup(t, g))
            : groups.some((g) => matchesGroup(t, g))
    );
    if (options.sortBy) result = sortTracks(result, options.sortBy, options.sortDir ?? "asc");
    if (options.limit && options.limit > 0) result = result.slice(0, options.limit);
    return result;
}

/** Year/BPM condition as a "from–to" range for the editor (either end may be open). */
export function conditionRange(c: SmartCondition): { from?: number; to?: number } {
    const a = bound(c.value);
    switch (c.op) {
        case "between":
            return { from: a, to: bound(c.value2) };
        case "gte":
            return { from: a };
        case "lte":
            return { to: a };
        default:
            // "is" / "isNot" from older rules: shown as a one-value range.
            return { from: a, to: a };
    }
}

/** Builds a year/BPM condition from a range; an open end becomes "≥" or "≤". */
export function rangeCondition(
    field: "year" | "bpm",
    from: number | undefined,
    to: number | undefined
): SmartCondition {
    const a = bound(from);
    const b = bound(to);
    if (a !== undefined && b !== undefined)
        return { field, op: "between", value: Math.min(a, b), value2: Math.max(a, b) };
    if (a !== undefined) return { field, op: "gte", value: a };
    if (b !== undefined) return { field, op: "lte", value: b };
    return { field, op: "between", value: 0 };
}

export function emptyRules(): SmartRules {
    return {
        match: "all",
        groups: [{ match: "all", conditions: [{ field: "genre", op: "is", value: "" }] }],
    };
}
