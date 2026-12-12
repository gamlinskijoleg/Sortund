import { Directory, File, Paths } from "expo-file-system";
import { launchImageLibraryAsync } from "expo-image-picker";
import { log } from "../utils/logger";
import { coverExtension, unusedCoverFiles } from "./cover-files";

/** Covers live in the document directory: the system may empty the cache, breaking stored URIs. */
function coversDirectory(): Directory {
    const dir = new Directory(Paths.document, "playlist-covers");
    if (!dir.exists) dir.create({ intermediates: true });
    return dir;
}

/**
 * Lets the user pick an image from the gallery, cropped to a square, and copies it into the
 * covers directory (the picker's own file is temporary). Returns the copy's URI, or null when the
 * user cancelled.
 */
export async function pickPlaylistCover(playlistId: string): Promise<string | null> {
    const result = await launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.85,
    });
    const asset = result.canceled ? undefined : result.assets[0];
    if (!asset) return null;
    // A new name per pick: the image cache would otherwise keep showing the previous picture.
    const target = new File(
        coversDirectory(),
        `${playlistId}_${Date.now()}.${coverExtension(asset.uri)}`
    );
    await new File(asset.uri).copy(target);
    return target.uri;
}

/** Deletes cover files that none of `usedUris` points to. */
export function deleteUnusedCovers(usedUris: (string | undefined)[]) {
    try {
        const files = coversDirectory()
            .list()
            .flatMap((entry) => (entry instanceof File ? [entry.uri] : []));
        for (const uri of unusedCoverFiles(files, usedUris)) new File(uri).delete();
    } catch (error) {
        log.warn("Failed to clean up playlist covers", error);
    }
}
