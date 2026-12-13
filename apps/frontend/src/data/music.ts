import {
    Album,
    Asset,
    AssetField,
    MediaType,
    Query,
    requestPermissionsAsync,
    type AssetMetadata,
} from "expo-media-library";
import { useEffect } from "react";
import { getArtwork, getMetadata } from "react-native-audio-metadata";
import {
    getCachedTracks,
    getTracksById,
    initDatabase,
    relocateArtwork,
    upsertScannedTracksAsync,
    deleteTracksByIdAsync,
    setContentHashesAsync,
    kvGet,
    kvSet,
} from "./db";
import { computeContentHash } from "./file-signature";
import { parseTrackName, TITLE_PARSER_VERSION } from "../library/title-parser";
import { usePlayerStore } from "../store/usePlayerStore";
import { useScanStore } from "../store/useScanStore";
import {
    cacheDirectoryUri,
    moveToArtworkDirectory,
    saveArtworkFromBase64,
} from "@/utils/file-utils";
import { log } from "@/utils/logger";
import { isInMusicFolder } from "../library/music-folder";
import type { MusicTrack } from "./types";

export type { MusicTrack } from "./types";

/** Formats supported by the scanner and the analysis service. */
const SUPPORTED_EXTENSIONS = ["mp3", "m4a", "wav", "ogg", "flac"];

function isSupportedFile(filename: string): boolean {
    return SUPPORTED_EXTENSIONS.includes(
        filename.slice(filename.lastIndexOf(".") + 1).toLowerCase()
    );
}

function colorFromName(value: string) {
    let hash = 0;
    for (let index = 0; index < value.length; index += 1) {
        hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
    }
    return `hsl(${hash % 360} 52% 46%)`;
}

/** react-native-audio-metadata reports the duration in milliseconds on Android and iOS. */
function durationMs(value: unknown): number {
    const ms = Number(value);
    return Number.isFinite(ms) && ms > 0 ? Math.round(ms) : 0;
}

/** Reloads the in-memory library from SQLite (call after changes to many tracks). */
export function refreshLibrary() {
    usePlayerStore.getState().setLibraryTracks(getCachedTracks());
}

/**
 * Reloads only the given tracks: one indexed query instead of reading the whole library again.
 * Unchanged tracks keep their object identity, so lists re-render only the changed rows.
 */
export function refreshTracks(assetIds: string[]) {
    const fresh = new Map(getTracksById(assetIds).map((t) => [t.assetId, t]));
    const { allTracks, setLibraryTracks } = usePlayerStore.getState();
    setLibraryTracks(allTracks.map((t) => fresh.get(t.assetId) ?? t));
}

let isSyncingLibrary = false;

let scanListeners: (() => void)[] = [];

/** Called after every library scan (startup, quick and full rescan), e.g. to apply waiting sync data. */
export function onLibraryScanned(listener: () => void) {
    scanListeners.push(listener);
    return () => {
        scanListeners = scanListeners.filter((l) => l !== listener);
    };
}

function notifyLibraryScanned() {
    for (const listener of scanListeners) {
        try {
            listener();
        } catch (error) {
            log.warn("Library-scanned listener failed", error);
        }
    }
}

async function backfillContentHashes(tracks: MusicTrack[], onProgress: () => void) {
    if (tracks.length === 0) return;
    log.debug(`Computing file signatures for ${tracks.length} tracks...`);
    const CHUNK = 50;
    for (let i = 0; i < tracks.length; i += CHUNK) {
        const hashes = new Map<string, string>();
        for (const t of tracks.slice(i, i + CHUNK)) {
            const hash = computeContentHash(t.sourceUri, t.filename ?? t.sourceUri);
            if (hash) hashes.set(t.assetId, hash);
        }
        await setContentHashesAsync(hashes);
        // Give the UI thread a chance to render between chunks of synchronous file reads.
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
    onProgress();
}

/**
 * Android albums are single folders (subfolders are separate albums), so the Music folder and
 * every folder inside it (e.g. Music/Telegram Music) are collected by checking where one audio
 * file of each album lies. `complete` is false when some album could not be inspected.
 */
async function findMusicAlbums(): Promise<{ albums: Album[]; complete: boolean }> {
    const albums: Album[] = [];
    let complete = true;
    for (const album of await Album.getAll()) {
        try {
            const [sample] = await new Query()
                .album(album)
                .eq(AssetField.MEDIA_TYPE, MediaType.AUDIO)
                .limit(1)
                .exe();
            if (sample && isInMusicFolder(await sample.getUri())) albums.push(album);
        } catch (error) {
            complete = false;
            log.warn("Could not inspect an album:", error);
        }
    }
    return { albums, complete };
}

/**
 * Cached tracks may be deleted only when they are a small part of the library: removing most of it
 * at once usually means a storage volume (SD card) is not mounted rather than that files were deleted.
 */
export const MASS_DELETION_MIN = 20;

export function isMassDeletion(deleted: number, cached: number): boolean {
    return deleted >= MASS_DELETION_MIN && deleted > cached / 2;
}

export type SyncOptions = {
    /** Remove missing tracks even when that would delete most of the library (full rescan). */
    allowMassDeletion?: boolean;
    /** Called with the number of files read so far and the number to read (after the listing). */
    onFileProgress?: (done: number, total: number) => void;
};

/**
 * Scans the device's Music folder with all its subfolders. Only new and modified files are read again;
 * records of deleted files are removed — unless the scan was incomplete, because a removed record also loses
 * favourites, manual edits and playlist membership.
 */
export async function syncMusicLibrary(
    cachedTracks: MusicTrack[],
    onProgress: () => void,
    options: SyncOptions = {}
) {
    if (isSyncingLibrary) {
        log.debug("Synchronization is already running. Skipping...");
        return;
    }
    isSyncingLibrary = true;
    try {
        const { setStatus } = useScanStore.getState();
        const permission = await requestPermissionsAsync(false, ["audio"]);
        if (!permission.granted) {
            log.warn("Access to audio files denied.");
            setStatus({ kind: "denied", canAskAgain: permission.canAskAgain });
            return;
        }

        const { albums, complete: albumsComplete } = await findMusicAlbums();
        let scanComplete = albumsComplete;
        if (albums.length === 0) {
            log.warn("No audio found in the Music folder.");
            setStatus({ kind: "empty" });
            return;
        }
        setStatus({ kind: "ok" });

        // One bulk MediaStore query per album returns ids, names and modification times; reading
        // them per asset would cost a native call (and a ContentResolver query) for every file.
        const found: AssetMetadata[] = [];
        for (const album of albums) {
            try {
                found.push(
                    ...(await new Query()
                        .album(album)
                        .eq(AssetField.MEDIA_TYPE, MediaType.AUDIO)
                        .exeForMetadata())
                );
            } catch (error) {
                scanComplete = false;
                log.warn("Could not list the files of an album:", error);
            }
        }
        log.debug(`Found ${found.length} tracks in ${albums.length} Music folder(s)`);

        const cachedMap = new Map(cachedTracks.map((t) => [t.assetId, t]));
        const currentAssetIds = new Set<string>();
        const assetsToProcess: {
            asset: Asset;
            cleanId: string;
            fileModTime: number;
            filename: string | null;
        }[] = [];

        for (const item of found) {
            const rawId = item.id;
            const cleanId = rawId.slice(rawId.lastIndexOf("/") + 1);
            currentAssetIds.add(cleanId);
            // Other audio in the Music folder (voice notes, ringtones…) is never stored, so it would
            // otherwise be opened again on every scan.
            if (item.filename && !isSupportedFile(item.filename)) continue;
            const cached = cachedMap.get(cleanId);
            const fileModTime = item.modificationTime || 0;
            if (!cached || (cached.modificationTime || 0) < fileModTime) {
                assetsToProcess.push({
                    asset: new Asset(rawId),
                    cleanId,
                    fileModTime,
                    filename: item.filename,
                });
            }
        }

        const deletedIds = cachedTracks
            .map((t) => t.assetId)
            .filter((id) => !currentAssetIds.has(id));
        if (deletedIds.length > 0) {
            if (!scanComplete) {
                log.warn(
                    `Scan incomplete: keeping ${deletedIds.length} tracks that were not found.`
                );
            } else if (
                !options.allowMassDeletion &&
                isMassDeletion(deletedIds.length, cachedTracks.length)
            ) {
                log.warn(
                    `${deletedIds.length} of ${cachedTracks.length} tracks were not found; ` +
                        "keeping them (storage not mounted?). A full rescan removes them."
                );
            } else {
                log.debug(`Deleting ${deletedIds.length} tracks...`);
                await deleteTracksByIdAsync(deletedIds);
                onProgress();
            }
        }

        // Tracks scanned before file signatures existed get one without re-reading their tags.
        const toProcess = new Set(assetsToProcess.map((a) => a.cleanId));
        await backfillContentHashes(
            cachedTracks.filter(
                (t) => !t.contentHash && currentAssetIds.has(t.assetId) && !toProcess.has(t.assetId)
            ),
            onProgress
        );

        if (assetsToProcess.length === 0) {
            log.debug("No new or modified tracks to process.");
            return;
        }
        log.debug(`Processing ${assetsToProcess.length} new/modified tracks...`);
        options.onFileProgress?.(0, assetsToProcess.length);

        const CHUNK_SIZE = 10;
        for (let i = 0; i < assetsToProcess.length; i += CHUNK_SIZE) {
            const chunk = assetsToProcess.slice(i, i + CHUNK_SIZE);
            const processedChunk: MusicTrack[] = [];

            await Promise.all(
                chunk.map(async ({ asset, cleanId, fileModTime, filename: knownName }) => {
                    try {
                        const filename = knownName || (await asset.getFilename());
                        if (!isSupportedFile(filename)) return;
                        const uri = await asset.getUri();

                        const cleanMetadataUri = decodeURIComponent(uri).replace("file://", "");
                        const [metadata, fetchedArtwork] = await Promise.all([
                            getMetadata(cleanMetadataUri),
                            getArtwork(cleanMetadataUri),
                        ]);

                        let artwork = fetchedArtwork || undefined;
                        if (artwork && artwork.startsWith("data:")) {
                            artwork = saveArtworkFromBase64(artwork, cleanId) ?? undefined;
                        }

                        // Messy names ("a-ha - Take On Me (Lyrics)", artist "Vibe Music") become a
                        // clean artist and title; without tags they come from the file name.
                        const name = parseTrackName({
                            filename,
                            tagTitle: metadata.title,
                            tagArtist: metadata.artist,
                            tagAlbum: metadata.album,
                        });
                        processedChunk.push({
                            assetId: cleanId,
                            sourceUri: uri,
                            filename,
                            title: name.title || filename.replace(/\.[^.]+$/, ""),
                            // Empty when unknown; screens show it translated (artistLabel).
                            artist: name.artist,
                            album: metadata.album?.trim() || name.album || undefined,
                            artwork,
                            duration: durationMs(metadata.duration),
                            color: colorFromName(filename),
                            modificationTime: fileModTime,
                            contentHash: computeContentHash(uri, filename),
                            nameLookup: name.lookup
                                ? { ...name.lookup, isCover: name.isCover }
                                : undefined,
                        });
                    } catch (error) {
                        log.error(`Error processing track ${cleanId}:`, error);
                    }
                })
            );

            if (processedChunk.length > 0) {
                await upsertScannedTracksAsync(processedChunk);
                onProgress();
            }
            options.onFileProgress?.(i + chunk.length, assetsToProcess.length);
        }
        log.debug("Library synchronization completed.");
    } finally {
        isSyncingLibrary = false;
    }
}

const PARSER_VERSION_KEY = "library.titleParserVersion";

/**
 * Shows the cached library at once. Returns the tracks the scan compares the device against, or
 * null when the database could not be opened.
 */
function showCachedLibrary(): { known: MusicTrack[]; reparse: boolean } | null {
    const store = usePlayerStore.getState();
    try {
        initDatabase();
        try {
            // Older versions kept artwork in the cache directory, which the system may empty; it
            // is moved once, afterwards this is one query with no result. Lost files are re-read.
            relocateArtwork(cacheDirectoryUri(), moveToArtworkDirectory);
        } catch (error) {
            log.warn("Could not move artwork out of the cache directory", error);
        }
        const cached = getCachedTracks();
        store.setLibraryTracks(cached);
        if (cached.length > 0) store.setLibraryLoading(false);
        // After an update of the name cleaning, every file is read again once so the new rules
        // apply to the whole library (analysed and edited tracks keep their names).
        const reparse = kvGet(PARSER_VERSION_KEY) !== String(TITLE_PARSER_VERSION);
        const known = reparse ? cached.map((t) => ({ ...t, modificationTime: 0 })) : cached;
        return { known, reparse };
    } catch (error) {
        log.error("Error initializing tracks database:", error);
        store.setLibraryLoading(false);
        return null;
    }
}

/**
 * Loads the cached library instantly, then rescans the device in the background. Resolves once the
 * scan has finished (the settings screen shows it while it runs).
 */
export async function startLibrarySync(force = false): Promise<void> {
    const store = usePlayerStore.getState();
    if (store.hasSynced && !force) return;
    store.setHasSynced(true);

    const library = showCachedLibrary();
    if (!library) return;
    // Lets the first screen render before the scan starts reading files.
    await new Promise((resolve) => setTimeout(resolve, 500));
    try {
        await syncMusicLibrary(library.known, () => {
            refreshLibrary();
            usePlayerStore.getState().setLibraryLoading(false);
        });
        if (library.reparse) kvSet(PARSER_VERSION_KEY, String(TITLE_PARSER_VERSION));
    } catch (error) {
        log.error("Error during syncMusicLibrary:", error);
    } finally {
        usePlayerStore.getState().setLibraryLoading(false);
        notifyLibraryScanned();
    }
}

/**
 * Manual rescan from the settings. The quick one reads only new and modified files;
 * the full one reads every file again (useful when tags were changed by another app).
 */
export function rescanLibrary(full: boolean): Promise<void> {
    if (!full) return startLibrarySync(true);
    // Pretending every cached file is older than it is forces all of them to be re-read,
    // while deleted files are still detected through the cached ids. As an explicit user action it
    // may also remove most of the library (e.g. after the user really deleted a whole SD card).
    const cached = getCachedTracks().map((t) => ({ ...t, modificationTime: 0 }));
    const { setProgress } = useScanStore.getState();
    // Until the files are listed the settings show the bar without a fill.
    setProgress({ done: 0, total: 0 });
    return syncMusicLibrary(cached, refreshLibrary, {
        allowMassDeletion: true,
        onFileProgress: (done, total) => setProgress({ done, total }),
    })
        .catch((error) => log.error("Full rescan failed:", error))
        .finally(() => {
            setProgress(null);
            refreshLibrary();
            notifyLibraryScanned();
        });
}

export function useMusicLibrary() {
    useEffect(() => {
        void startLibrarySync();
    }, []);
}
