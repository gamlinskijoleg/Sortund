import type { MusicTrack, TagCategory } from "../data/types";
import { formatDuration, trackYear } from "./track-utils";

/** AI labels below this confidence are noise for a summary (the details view still lists them). */
export const SUMMARY_MIN_CONFIDENCE = 0.4;

/** What a summary chip shows; `translate` marks values that go through the value dictionary. */
export type SummaryChip = { key: string; text: string; translate: boolean };

const CATEGORY_ORDER: TagCategory[] = ["genre", "mood", "vocal", "language", "theme"];
const TRANSLATED: ReadonlySet<TagCategory> = new Set([
    "genre",
    "mood",
    "vocal",
    "language",
    "theme",
]);

/**
 * One row of short facts under the track title: genre, mood, vocal, language and themes from
 * the analysis (only confident labels, minus the ones the user removed), then tempo and key.
 * Values that came from the file's own tags (genre, mood) fill in when the analysis has none.
 */
export function summaryChips(
    track: Pick<MusicTrack, "tagDetails" | "removedTags" | "genre" | "mood" | "bpm" | "musicalKey">
): SummaryChip[] {
    const removed = new Set((track.removedTags ?? []).map((x) => x.toLowerCase()));
    const seen = new Set<string>();
    const chips: SummaryChip[] = [];
    const push = (text: string | undefined, translate: boolean) => {
        const value = text?.trim();
        if (!value || seen.has(value.toLowerCase()) || removed.has(value.toLowerCase())) return;
        seen.add(value.toLowerCase());
        chips.push({ key: value.toLowerCase(), text: value, translate });
    };

    const confident = (track.tagDetails ?? []).filter(
        (tag) => tag.confidence >= SUMMARY_MIN_CONFIDENCE
    );
    for (const category of CATEGORY_ORDER) {
        const tags = confident
            .filter((tag) => tag.category === category)
            .sort((a, b) => b.confidence - a.confidence);
        if (tags.length === 0) {
            if (category === "genre") push(track.genre, true);
            if (category === "mood") push(track.mood, true);
            continue;
        }
        for (const tag of tags) push(tag.label, TRANSLATED.has(category));
    }
    if (track.bpm) push(`${Math.round(track.bpm)} BPM`, false);
    push(track.musicalKey, false);
    return chips;
}

/** "Album, 2006 (4:04)": the facts that used to fill a separate details list. */
export function trackSubline(track: Pick<MusicTrack, "album" | "year" | "date" | "duration">) {
    const year = trackYear(track);
    const head = [track.album?.trim(), year].filter(Boolean).join(", ");
    const time = track.duration > 0 ? formatDuration(track.duration) : "";
    if (head && time) return `${head} (${time})`;
    return head || time;
}
