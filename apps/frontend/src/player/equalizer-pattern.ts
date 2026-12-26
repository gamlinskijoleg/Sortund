/**
 * Heights of the "now playing" equaliser bars.
 *
 * They move in steps instead of on every frame: a looping Reanimated animation redraws the window
 * at the full 120 Hz, which took 57 % of the RenderThread and 48 % of the main thread on a Pixel 9 Pro.
 */

/** Height of the equaliser and of its bars at full scale (dp). */
export const EQ_HEIGHT = 14;

/** Lowest bar height while playing (dp): stays visible instead of vanishing into a dot. */
export const EQ_MIN = 4;

/** How long each step is shown (ms), about 22 steps per second. */
export const EQ_STEP_MS = 45;

/** Heights while paused: uneven bars stay recognisable instead of turning into dots. */
export const EQ_REST: readonly [number, number, number] = [8, 13, 6];

/** Each bar follows its own wave: period in ticks, phase in radians. Unequal periods hide the loop. */
type Bar = { period: number; phase: number };
const BARS: readonly [Bar, Bar, Bar] = [
    { period: 21, phase: 0.0 },
    { period: 29, phase: 2.1 },
    { period: 17, phase: 4.2 },
];

const TWO_PI = Math.PI * 2;
const SPAN = EQ_HEIGHT - EQ_MIN;

function barHeight(tick: number, period: number, phase: number): number {
    const angle = (TWO_PI * tick) / period + phase;
    const wave = Math.sin(angle) + 0.2 * Math.sin(2 * angle + 0.7); // between -1.2 and 1.2
    return EQ_MIN + ((wave + 1.2) / 2.4) * SPAN;
}

/** Bar heights at the `tick`-th step. */
export function equalizerHeights(tick: number): [number, number, number] {
    return [
        barHeight(tick, BARS[0].period, BARS[0].phase),
        barHeight(tick, BARS[1].period, BARS[1].phase),
        barHeight(tick, BARS[2].period, BARS[2].phase),
    ];
}
