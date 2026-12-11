/** Largest cover the full player shows (points). */
export const ARTWORK_MAX = 380;
/** Below this the cover stops shrinking and the player scrolls instead. */
export const ARTWORK_MIN = 96;

/**
 * Side of the square cover in the full player: as wide as the screen allows, but never taller
 * than the height left over by the other parts, so the controls stay on screen on short phones
 * and with large system fonts.
 *
 * `width` is the content width; `freeHeight` is the viewport height minus everything that is not
 * the cover, or `undefined` before the first layout pass (then only the width counts). When even
 * the smallest cover does not fit, the cover keeps `ARTWORK_MIN` and the player scrolls.
 */
export function fitArtwork(width: number, freeHeight: number | undefined): number {
    const byWidth = Math.max(0, Math.min(width, ARTWORK_MAX));
    if (freeHeight === undefined) return Math.floor(byWidth);
    return Math.floor(Math.max(Math.min(ARTWORK_MIN, byWidth), Math.min(byWidth, freeHeight)));
}
