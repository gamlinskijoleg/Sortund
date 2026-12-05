import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import type { MusicTrack } from "../data/types";
import { pathFromUri } from "./music-folder";
import { trackYear } from "./track-utils";
import { writeId3 } from "./id3";

export type WriteTagsOutcome =
    | { kind: "written" }
    | { kind: "copy"; uri: string }
    | { kind: "unsupported" };

/**
 * Writes the final metadata into the MP3 file (REQ 42). Android's scoped storage usually forbids
 * modifying files owned by other apps (the write is refused before the file is opened); then a
 * tagged copy is created for the user to share or save (`shareTaggedCopy`).
 *
 * The file is rewritten in place rather than replaced by a renamed temporary file: a new file
 * would get a new media-store id, and the track would lose its favourite, edits and playlists.
 */
export async function writeTagsToFile(track: MusicTrack): Promise<WriteTagsOutcome> {
    const name = track.filename ?? pathFromUri(track.sourceUri).split("/").pop() ?? "track.mp3";
    if (!name.toLowerCase().endsWith(".mp3")) return { kind: "unsupported" };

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
        // Only needed until it is shared, so it goes to the cache instead of filling app storage.
        const dir = new Directory(Paths.cache, "tagged");
        if (!dir.exists) dir.create({ intermediates: true });
        const copy = new File(dir, name);
        copy.create({ overwrite: true });
        await copy.write(tagged);
        return { kind: "copy", uri: copy.uri };
    }
}

/** Opens the share sheet for a tagged copy created by `writeTagsToFile`. */
export function shareTaggedCopy(uri: string): Promise<void> {
    return Sharing.shareAsync(uri, {
        mimeType: "audio/mpeg",
        dialogTitle: pathFromUri(uri).split("/").pop(),
    });
}
