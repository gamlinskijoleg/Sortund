import { analysisApi } from "../api/endpoints";
import { hasSession } from "../api/client";
import { getPendingNameLookups, getTrack, updateTrack } from "../data/db";
import { refreshTracks } from "../data/music";
import { useLibraryStore } from "../store/useLibraryStore";
import { log } from "@/utils/logger";
import { applyNameLookup, nameKey, type ParsedTrackName } from "./title-parser";

/** The server asks the music catalogues for 50 names at a time; one batch is one such round. */
const BATCH = 50;
let running = false;

/**
 * Sends names the scan could not split with confidence to the online check (signed-in users
 * only) and applies the answers. Runs in the background after a scan and after signing in;
 * tracks analysed or edited meanwhile are skipped, an answered track is not asked again.
 */
export async function runNameLookups(): Promise<void> {
    if (running || !hasSession()) return;
    running = true;
    try {
        const libraryArtists = new Set(
            useLibraryStore
                .getState()
                .allTracks.map((t) => nameKey(t.artist))
                .filter(Boolean)
        );
        for (;;) {
            const pending = getPendingNameLookups(BATCH);
            if (pending.length === 0) return;
            const { results } = await analysisApi.names(
                pending.map((p) => ({
                    query: p.lookup.query,
                    isCover: p.lookup.isCover,
                    artist: p.lookup.artist,
                    title: p.lookup.title,
                }))
            );
            const changed: string[] = [];
            pending.forEach((p, i) => {
                const current = getTrack(p.assetId);
                const edited = current?.userEdited?.some((f) => f === "title" || f === "artist");
                const parsed: ParsedTrackName = {
                    title: p.title,
                    artist: p.artist,
                    isCover: !!p.lookup.isCover,
                    needsLookup: true,
                    lookup: p.lookup,
                };
                const applied =
                    current && !current.isAnalyzed && !edited
                        ? applyNameLookup(parsed, results[i], libraryArtists)
                        : null;
                updateTrack(p.assetId, { nameLookup: undefined, ...(applied ?? {}) });
                if (applied) changed.push(p.assetId);
            });
            if (changed.length) refreshTracks(changed);
            if (pending.length < BATCH) return;
        }
    } catch (error) {
        log.warn("Name lookup failed", error);
    } finally {
        running = false;
    }
}
