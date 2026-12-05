import { NetworkError } from "../api/client";
import type { MusicTrack } from "../data/types";
import type { TranslationKey } from "../i18n";

/**
 * Analysed library tracks that can be compared with the source track, one per fingerprint
 * (the first copy wins), excluding the source itself and its duplicates.
 */
export function similarCandidates(
    library: MusicTrack[],
    assetId: string | undefined,
    sourceFingerprint: string | undefined
): Map<string, MusicTrack> {
    const byFingerprint = new Map<string, MusicTrack>();
    for (const t of library) {
        if (!t.fingerprint || t.assetId === assetId || t.fingerprint === sourceFingerprint)
            continue;
        if (!byFingerprint.has(t.fingerprint)) byFingerprint.set(t.fingerprint, t);
    }
    return byFingerprint;
}

export type SimilarScore = { fingerprint: string; score: number };

/** Maps server scores to library tracks; tracks that disappeared meanwhile are dropped. */
export function toSimilarTracks(
    scores: SimilarScore[],
    candidates: Map<string, MusicTrack>
): { track: MusicTrack; score: number }[] {
    return scores.flatMap((s) => {
        const track = candidates.get(s.fingerprint);
        return track ? [{ track, score: s.score }] : [];
    });
}

/** Message for a failed similarity request (the server's own text is English and technical). */
export function similarErrorKey(error: unknown): TranslationKey {
    return error instanceof NetworkError ? "auth.network" : "similar.failed";
}
