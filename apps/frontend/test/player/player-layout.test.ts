/**
 * Cover size of the full player: limited by width and by the height left for it, so the
 * controls stay visible on short screens and with large system fonts.
 */
import { ARTWORK_MAX, ARTWORK_MIN, fitArtwork } from "../../src/player/player-layout";

describe("fitArtwork", () => {
    it("uses the width alone before the first layout pass", () => {
        expect(fitArtwork(312, undefined)).toBe(312);
        expect(fitArtwork(600, undefined)).toBe(ARTWORK_MAX);
    });

    it("keeps the full width-based size when there is enough height", () => {
        expect(fitArtwork(312, 500)).toBe(312);
    });

    it("shrinks the cover to the free height on short screens", () => {
        expect(fitArtwork(312, 220.6)).toBe(220);
    });

    it("never goes below the minimum; the player scrolls instead", () => {
        expect(fitArtwork(312, 40)).toBe(ARTWORK_MIN);
        expect(fitArtwork(312, -120)).toBe(ARTWORK_MIN);
    });

    it("does not exceed the width even when the minimum is larger", () => {
        expect(fitArtwork(ARTWORK_MIN - 16, 10)).toBe(ARTWORK_MIN - 16);
    });

    it("never returns a negative size", () => {
        expect(fitArtwork(-5, 100)).toBe(0);
    });
});
