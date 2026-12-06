/**
 * Values the AI worker can assign (apps/ai-worker/app/core/taxonomy.py). Editors offer them even
 * before any track in the library carries them, so a rule can be prepared in advance.
 */
export const GENRES = [
    "blues",
    "classical",
    "country",
    "disco",
    "hiphop",
    "jazz",
    "metal",
    "pop",
    "reggae",
    "rock",
] as const;

export const MOODS = [
    "energetic",
    "happy",
    "calm",
    "sad",
    "romantic",
    "aggressive",
    "dark",
] as const;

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
