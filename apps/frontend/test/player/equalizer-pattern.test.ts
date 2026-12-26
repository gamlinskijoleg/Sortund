/**
 * Stepped equaliser: heights stay inside the bar, move smoothly without short loops, and the bars
 * move independently.
 */
import { EQ_HEIGHT, EQ_MIN, EQ_REST, equalizerHeights } from "../../src/player/equalizer-pattern";

describe("equalizerHeights", () => {
    const loop = Array.from({ length: 120 }, (_, tick) => equalizerHeights(tick));

    it("keeps every bar between a visible minimum and full height", () => {
        for (const step of loop) {
            for (const h of step) {
                expect(h).toBeGreaterThanOrEqual(EQ_MIN);
                expect(h).toBeLessThanOrEqual(EQ_HEIGHT);
            }
        }
        for (const h of EQ_REST) expect(h).toBeLessThanOrEqual(EQ_HEIGHT);
    });

    it("moves smoothly with small per-step deltas instead of large jumps", () => {
        for (let tick = 0; tick < 100; tick++) {
            const now = equalizerHeights(tick);
            const next = equalizerHeights(tick + 1);
            expect(next).not.toEqual(now);
            for (let i = 0; i < 3; i++) {
                expect(Math.abs(next[i]! - now[i]!)).toBeLessThanOrEqual(2.5);
            }
        }
    });

    it("does not repeat within a few seconds", () => {
        const steps = loop.map((heights) => heights.map((h) => h.toFixed(3)).join());
        expect(new Set(steps).size).toBe(loop.length);
    });
});
