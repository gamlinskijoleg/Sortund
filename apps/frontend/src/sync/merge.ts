/**
 * Inserts the `extra` entries of `order` into the local list, each one right after the closest
 * preceding entry of `order` that is still in the local list (or at the start). Used to keep
 * tracks this device does not have when a playlist is uploaded, and to put tracks that appeared
 * later at their remote position.
 */
export function mergePlaylistKeys(
    localKeys: string[],
    order: string[],
    extra: ReadonlySet<string>
): string[] {
    const local = new Set(localKeys);
    const afterAnchor = new Map<string | null, string[]>();
    let anchor: string | null = null;
    for (const key of order) {
        if (extra.has(key) && !local.has(key)) {
            afterAnchor.set(anchor, [...(afterAnchor.get(anchor) ?? []), key]);
        } else if (local.has(key)) {
            anchor = key;
        }
    }
    const result = [...(afterAnchor.get(null) ?? [])];
    for (const key of localKeys) result.push(key, ...(afterAnchor.get(key) ?? []));
    return [...new Set(result)];
}
