/**
 * Values the AI worker can assign (genres: apps/ai-worker/app/core/genres.py; moods: the MTG mood
 * heads in apps/ai-worker/app/ml/audio_tags.py). Editors offer them even before any track in the
 * library carries them, so a rule can be prepared in advance; older values found in the library
 * (e.g. "disco" from the first genre model) are added by withLibraryValues.
 */
export const GENRES = [
    "rock",
    "metal",
    "pop",
    "electronic",
    "hiphop",
    "r&b",
    "jazz",
    "blues",
    "classical",
    "country",
    "folk",
    "reggae",
    "latin",
    "soundtrack",
] as const;

export const MOODS = ["energetic", "happy", "calm", "sad", "aggressive"] as const;

export const THEMES = [
    "love",
    "heartbreak",
    "party",
    "friendship",
    "freedom",
    "struggle",
    "war",
    "homeland",
    "nature",
    "nostalgia",
    "success",
    "faith",
    "society",
    "loneliness",
    "self-confidence",
] as const;

/** Language codes the worker reports, plus "instrumental" for tracks without vocals. */
export const LANGUAGES = [
    "uk",
    "en",
    "pl",
    "de",
    "fr",
    "es",
    "it",
    "ja",
    "ko",
    "pt",
    "instrumental",
] as const;

const PITCHES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export const KEYS = PITCHES.flatMap((p) => [`${p} major`, `${p} minor`]);

/** Taxonomy values first, then anything else found in the library (case-insensitive union). */
export function withLibraryValues(base: readonly string[], fromLibrary: string[]): string[] {
    const seen = new Set(base.map((x) => x.toLowerCase()));
    const extra = fromLibrary.filter((x) => {
        const key = x.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
    return [...base, ...extra];
}
