import { cleanServiceTitle } from "../library/title-parser";
import { getTrack, updateTrack } from "./db";
import { refreshTracks } from "./music";
import type { EditableField, MusicTrack, TagDetail, TagCategory } from "./types";
import { isOneOf, typedKeys } from "../utils/guards";
import type { AnalysisResult } from "../api/endpoints";
import { correctionsApi } from "../api/endpoints";
import { hasSession } from "../api/client";
import { trackYear } from "../library/track-utils";
import { log } from "@/utils/logger";

export function toggleFavourite(assetId: string): boolean {
    const track = getTrack(assetId);
    if (!track) return false;
    const isFavourite = !track.isFavourite;
    updateTrack(assetId, { isFavourite, userUpdatedAt: Date.now() });
    refreshTracks([assetId]);
    return isFavourite;
}

export type TrackEdits = {
    title: string;
    artist: string;
    album?: string;
    year?: number;
    genre?: string;
    mood?: string;
    userTags: string[];
    removedTags: string[];
};

/**
 * Saves manual edits. Edited fields are remembered so a later analysis never overwrites
 * them; genre and mood fixes are sent to the server as training data.
 * The local save is synchronous (a failure throws before anything is returned); the returned
 * promise resolves once the corrections were uploaded (true) or could not be (false).
 */
export function saveTrackEdits(assetId: string, edits: TrackEdits): Promise<boolean> {
    const track = getTrack(assetId);
    if (!track) return Promise.resolve(false);

    const before = {
        title: track.title,
        artist: track.artist,
        album: track.album,
        // As shown in the editor: a track without its own year shows the one in its release date.
        year: trackYear(track),
        genre: track.genre,
        mood: track.mood,
    } satisfies Record<EditableField, string | number | undefined>;
    const after = {
        // A track needs a name: an empty title (or only spaces) keeps the current one.
        title: edits.title.trim() || track.title,
        artist: edits.artist.trim(),
        album: edits.album?.trim() || undefined,
        year: edits.year,
        genre: edits.genre?.trim() || undefined,
        mood: edits.mood?.trim() || undefined,
    } satisfies Record<EditableField, string | number | undefined>;
    const changed = typedKeys(after).filter(
        (f) => String(before[f] ?? "") !== String(after[f] ?? "")
    );
    const userEdited = [...new Set([...(track.userEdited ?? []), ...changed])];

    const yearChanged = changed.includes("year");
    updateTrack(assetId, {
        title: after.title,
        artist: after.artist,
        album: after.album,
        year: after.year,
        // The year falls back to the release date, so a cleared year must clear the date as well.
        date: yearChanged ? (after.year ? String(after.year) : undefined) : track.date,
        genre: after.genre,
        mood: after.mood,
        userTags: edits.userTags,
        removedTags: edits.removedTags,
        userEdited,
        userUpdatedAt: Date.now(),
    });
    refreshTracks([assetId]);

    const corrections = (["genre", "mood"] as const).flatMap((field) => {
        const newValue = after[field];
        return changed.includes(field) && newValue
            ? [{ field, oldValue: before[field] ?? null, newValue }]
            : [];
    });
    return sendCorrections(track.fingerprint, corrections);
}

async function sendCorrections(
    fingerprint: string | undefined,
    corrections: { field: "genre" | "mood"; oldValue: string | null; newValue: string }[]
): Promise<boolean> {
    if (!fingerprint || !hasSession()) return false;
    let sent = false;
    for (const { field, oldValue, newValue } of corrections) {
        try {
            await correctionsApi.create(fingerprint, field, oldValue, newValue);
            sent = true;
        } catch (error) {
            log.warn(`Could not send ${field} correction`, error);
        }
    }
    return sent;
}

const CATEGORIES: TagCategory[] = [
    "genre",
    "style",
    "mood",
    "instrument",
    "vocal",
    "language",
    "theme",
];

/** What the analysis service returns for an artist or title it could not determine. */
const UNKNOWN_FROM_SERVICE = new Set(["Unknown Artist", "Unknown Title"]);

const known = (value: string | null): string | undefined =>
    value && !UNKNOWN_FROM_SERVICE.has(value) ? value : undefined;

const cleanTitle = (title: string | undefined) => (title ? cleanServiceTitle(title) : title);

/** Stores an analysis result locally without overwriting fields the user edited by hand. */
export function applyAnalysisResult(
    track: MusicTrack,
    result: AnalysisResult,
    meta: {
        fingerprint: string | null;
        modelVersion: string | null;
        artwork?: string | null;
        /** The server still works out the themes: the track stays "processing" until they arrive. */
        partial?: boolean;
    }
) {
    const edited = new Set(track.userEdited ?? []);
    const keep = <T>(field: EditableField, current: T, next: T | null | undefined): T =>
        edited.has(field) ? current : (next ?? current);

    const tagDetails: TagDetail[] = result.tags.map((t) => ({
        label: t.label,
        category: isOneOf(CATEGORIES, t.category) ? t.category : "style",
        confidence: t.confidence,
    }));

    updateTrack(track.assetId, {
        // A placeholder must not replace what the file's tags say.
        // Recognised titles come with "(2022 Remaster)" and similar notes; those are dropped.
        title: keep("title", track.title, cleanTitle(known(result.title))),
        artist: keep("artist", track.artist, known(result.artist)),
        album: keep("album", track.album, result.album),
        year: keep("year", track.year, result.year),
        date: edited.has("year") ? track.date : (result.date ?? track.date),
        genre: keep("genre", track.genre, result.genre),
        mood: keep("mood", track.mood, result.mood),
        artwork: meta.artwork || track.artwork,
        analysis_source: result.metadata_source,
        fingerprint: meta.fingerprint ?? result.fingerprint,
        modelVersion: meta.modelVersion ?? result.model_version,
        bpm: result.bpm ?? undefined,
        musicalKey: result.key ?? undefined,
        language: result.language ?? undefined,
        themes: result.themes.map((t) => t.label),
        instruments: result.instruments.map((i) => i.label),
        vocal: result.vocal ?? undefined,
        lyrics: result.lyrics ?? undefined,
        lyricsSource: result.lyrics_source ?? undefined,
        syncedLyrics: result.synced_lyrics ?? undefined,
        tagDetails,
        isAnalyzed: true,
        analysisStatus: meta.partial ? "processing" : "done",
        analysisError: undefined,
    });
}
