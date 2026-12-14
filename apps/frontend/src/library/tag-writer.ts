import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import type { MusicTrack } from "../data/types";
import { getMediaWrite } from "./media-write";
import { pathFromUri } from "./music-folder";
import { trackYear } from "./track-utils";
import { writeId3 } from "./id3";

export type WriteTagsOutcome =
    | { kind: "written" }
    | { kind: "copy"; uri: string }
    | { kind: "denied" }
    | { kind: "unsupported" };

export type WriteAccess = "granted" | "denied" | "unavailable";

function fileName(track: MusicTrack): string {
    return track.filename ?? pathFromUri(track.sourceUri).split("/").pop() ?? "track.mp3";
}

/** Tags can be written into MP3 files only (ID3). */
export function canWriteTags(track: MusicTrack): boolean {
    return fileName(track).toLowerCase().endsWith(".mp3");
}

/**
 * Makes sure the file may be changed: on Android 11+ the system asks the user once per file
 * (MediaStore write request). "unavailable" means there is no such dialog (older Android or a
 * build without the native module); writing then falls back to a tagged copy.
 */
export async function ensureWriteAccess(track: MusicTrack): Promise<WriteAccess> {
    const mediaWrite = getMediaWrite();
    if (!mediaWrite) return "unavailable";
    if (mediaWrite.hasWriteAccess(track.assetId)) return "granted";
    return (await mediaWrite.requestWriteAccess([track.assetId])) ? "granted" : "denied";
}

/**
 * Replaces characters that Android's java.net.URI rejects in file:// paths (e.g. `[`, `]`, `#`,
 * `?`, `%`) while keeping readable letters, spaces and extension intact.
 */
function safeCacheFileName(name: string): string {
    const cleaned = name.replace(/[[\]#?%{}^`\\<>|"\p{Cc}]/gu, "_").trim();
    return cleaned || "track.mp3";
}

function cacheFile(name: string): File {
    // Only needed for a moment, so it goes to the cache instead of filling app storage.
    const dir = new Directory(Paths.cache, "tagged");
    if (!dir.exists) dir.create({ intermediates: true });
    const file = new File(dir, safeCacheFileName(name));
    file.create({ overwrite: true });
    return file;
}

/**
 * Writes the final metadata into the MP3 file.
 *
 * Files the app may change are rewritten directly. Files of other apps (Android's scoped
 * storage) are rewritten through MediaStore after the user allows it in the system dialog.
 * Without that dialog (older Android) a tagged copy is created to share or save instead.
 *
 * The file is always rewritten in place rather than replaced by a new file: a new file would
 * get a new media-store id, and the track would lose its favourite, edits and playlists.
 */
export async function writeTagsToFile(track: MusicTrack): Promise<WriteTagsOutcome> {
    if (!canWriteTags(track)) return { kind: "unsupported" };

    const source = new File(track.sourceUri);
    const tagged = writeId3(await source.bytes(), {
        title: track.title,
        artist: track.artist,
        album: track.album,
        year: trackYear(track),
        genre: track.genre,
        mood: track.mood,
        tags: track.tags,
    });

    try {
        await source.write(tagged);
        return { kind: "written" };
    } catch {
        // Not ours to change directly; see below.
    }

    const mediaWrite = getMediaWrite();
    if (mediaWrite) {
        const access = await ensureWriteAccess(track);
        if (access === "denied") return { kind: "denied" };
        const temp = cacheFile(fileName(track));
        try {
            await temp.write(tagged);
            await mediaWrite.writeFromFile(track.assetId, temp.uri);
            return { kind: "written" };
        } finally {
            try {
                temp.delete();
            } catch {
                // The cache is cleaned by the system anyway.
            }
        }
    }
    const temp = cacheFile(fileName(track));
    await temp.write(tagged);
    return { kind: "copy", uri: temp.uri };
}

/** Opens the share sheet for a tagged copy created by `writeTagsToFile`. */
export function shareTaggedCopy(uri: string): Promise<void> {
    return Sharing.shareAsync(uri, {
        mimeType: "audio/mpeg",
        dialogTitle: pathFromUri(uri).split("/").pop(),
    });
}
