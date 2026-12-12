/** Name of the file a URI points to (`file://` and `file:///` URIs of one file compare equal). */
function fileName(uri: string): string {
    return uri.slice(uri.lastIndexOf("/") + 1);
}

/**
 * Files of the playlist covers directory that no playlist uses any more: left behind by a replaced
 * cover or by a playlist deleted here or on another device.
 */
export function unusedCoverFiles(fileUris: string[], usedUris: (string | undefined)[]): string[] {
    const used = new Set(usedUris.flatMap((uri) => (uri ? [fileName(uri)] : [])));
    return fileUris.filter((uri) => !used.has(fileName(uri)));
}

/** Extension for a copied cover: the picked file's own image type, JPEG otherwise. */
export function coverExtension(uri: string): string {
    return /\.(png|webp|jpe?g|heic)$/i.exec(uri)?.[1]?.toLowerCase() ?? "jpg";
}
