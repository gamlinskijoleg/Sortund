/**
 * Stepped equaliser: heights stay inside the bar, repeat, and the bars move independently.
 */
import { EQ_HEIGHT, EQ_REST, equalizerHeights } from "../../src/player/equalizer-pattern";

describe("equalizerHeights", () => {
    const loop = Array.from({ length: 64 }, (_, tick) => equalizerHeights(tick));

    it("keeps every bar between a visible minimum and full height", () => {
        for (const step of loop) {
            for (const h of step) {
                expect(h).toBeGreaterThanOrEqual(4);
                expect(h).toBeLessThanOrEqual(EQ_HEIGHT);
            }
        }
        for (const h of EQ_REST) expect(h).toBeLessThanOrEqual(EQ_HEIGHT);
    });

    it("repeats after 16 steps", () => {
        expect(equalizerHeights(16)).toEqual(equalizerHeights(0));
        expect(equalizerHeights(37)).toEqual(equalizerHeights(5));
    });

    it("changes on every step and never moves all bars the same way", () => {
        for (let tick = 0; tick < 16; tick++) {
            const now = equalizerHeights(tick);
            const next = equalizerHeights(tick + 1);
            expect(next).not.toEqual(now);
            const sameDirection = now.every(
                (h, i) =>
                    Math.sign((next[i] ?? h) - h) === Math.sign((next[0] ?? 0) - (now[0] ?? 0))
            );
            expect(sameDirection).toBe(false);
        }
    });

    it("tolerates odd ticks", () => {
        expect(equalizerHeights(-1)).toEqual(equalizerHeights(15));
        expect(equalizerHeights(2.7)).toEqual(equalizerHeights(2));
    });
});
