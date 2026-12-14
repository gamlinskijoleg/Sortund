import { Directory, File, Paths } from "expo-file-system";
import { unusedCoverFiles } from "../library/cover-files";
import { log } from "./logger";

/**
 * Directory for artwork whose URI is stored in SQLite. It lies in the document directory: the
 * cache directory may be emptied by the system, which would leave the stored URIs broken.
 */
export function artworkDirectory(): Directory {
    const dir = new Directory(Paths.document, "artwork");
    if (!dir.exists) dir.create({ intermediates: true });
    return dir;
}

/**
 * Writes a `data:image/...;base64,` artwork string to a file (synchronously) and returns its URI.
 * The native metadata reader labels every picture as JPEG and image decoders detect the real
 * format from the content, so the file is always named `.jpg`.
 */
export function saveArtworkFromBase64(base64WithPrefix: string, assetId?: string): string | null {
    try {
        const base64Data = base64WithPrefix.replace(/^data:[^,]*;base64,/, "");
        const targetFile = new File(artworkDirectory(), `cover_${assetId || Date.now()}.jpg`);
        targetFile.writeSync(base64Data, { encoding: "base64" });
        return targetFile.uri;
    } catch (error) {
        log.warn("Failed to save base64 artwork string to file", error);
        return null;
    }
}

/** Deletes track artwork files that none of `usedUris` points to. */
export function deleteUnusedArtwork(usedUris: (string | undefined)[]) {
    try {
        const files = artworkDirectory()
            .list()
            .flatMap((entry) => (entry instanceof File ? [entry.uri] : []));
        for (const uri of unusedCoverFiles(files, usedUris)) new File(uri).delete();
    } catch (error) {
        log.warn("Failed to clean up track artwork", error);
    }
}

const EPHEMERAL_CACHE_DIRS = ["fragments", "tagged", "updates", "playlists"] as const;

/**
 * Removes temporary cache directories left behind by previous runs (interrupted uploads,
 * installed APK updates, exported playlists, tagged copies).
 */
export function cleanupCache() {
    for (const name of EPHEMERAL_CACHE_DIRS) {
        try {
            const dir = new Directory(Paths.cache, name);
            if (dir.exists) dir.delete();
        } catch (error) {
            log.warn(`Failed to clean cache directory ${name}`, error);
        }
    }
}
