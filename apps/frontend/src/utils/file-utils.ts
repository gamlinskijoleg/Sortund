import { Directory, File, Paths } from "expo-file-system";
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

/** URI prefix of the cache directory, where versions before the artwork directory kept artwork. */
export function cacheDirectoryUri(): string {
    return Paths.cache.uri.replace(/\/?$/, "/");
}

/**
 * Moves an artwork file into the artwork directory and returns its new URI, or null when the file
 * no longer exists. Throws when the file exists but could not be moved.
 */
export function moveToArtworkDirectory(uri: string): string | null {
    const file = new File(uri);
    if (!file.exists) return null;
    file.moveSync(artworkDirectory(), { overwrite: true });
    return file.uri;
}
