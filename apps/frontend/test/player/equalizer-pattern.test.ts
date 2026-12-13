/**
 * Stepped equaliser: heights stay inside the bar, move smoothly without short loops, and the bars
 * move independently.
 */
import {
    EQ_HEIGHT,
    EQ_MIN,
    EQ_PERIOD,
    EQ_REST,
    equalizerHeights,
} from "../../src/player/equalizer-pattern";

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

    it("does not repeat over short windows and wraps at EQ_PERIOD", () => {
        expect(equalizerHeights(16)).not.toEqual(equalizerHeights(0));
        expect(equalizerHeights(60)).not.toEqual(equalizerHeights(0));
        const a = equalizerHeights(5);
        const b = equalizerHeights(5 + EQ_PERIOD);
        for (let i = 0; i < 3; i++) expect(b[i]).toBeCloseTo(a[i]!, 6);
    });

    it("tolerates fractional and negative ticks", () => {
        expect(equalizerHeights(2.7)).toEqual(equalizerHeights(2));
        const neg = equalizerHeights(-1);
        const wrapped = equalizerHeights(EQ_PERIOD - 1);
        for (let i = 0; i < 3; i++) expect(neg[i]).toBeCloseTo(wrapped[i]!, 6);
    });
});
