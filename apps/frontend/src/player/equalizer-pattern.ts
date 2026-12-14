/**
 * Heights of the "now playing" equaliser bars.
 *
 * A per-frame Reanimated loop (`withRepeat(withTiming)`) on a 120 Hz phone redraws the window
 * ~120 times a second (RenderThread 57% + main thread 48% on a Pixel 9 Pro). Stepping at ~22 fps
 * (`EQ_STEP_MS = 45`) along three smooth waves with coprime periods gives a fluid, non-repeating
 * motion while cutting window redraws by ~5.5x.
 */

/** Height of the equaliser and of its bars at full scale (dp). */
export const EQ_HEIGHT = 14;

/** Lowest bar height while playing (dp): stays visible instead of vanishing into a dot. */
export const EQ_MIN = 4;

/** How long each step is shown (ms): ~22 steps per second (smooth, well below 60/120 Hz). */
export const EQ_STEP_MS = 45;

/** Heights while paused: uneven bars stay recognisable instead of turning into dots. */
export const EQ_REST: readonly [number, number, number] = [8, 13, 6];

/**
 * Coprime wave periods (in ticks) and phase offsets (radians) for the three bars.
 * LCM(21, 29, 17) = 10 353 ticks (~7.7 min) before the exact 3-bar combination repeats.
 */
type Bar = { period: number; phase: number };
const BARS: readonly [Bar, Bar, Bar] = [
    { period: 21, phase: 0.0 },
    { period: 29, phase: 2.1 },
    { period: 17, phase: 4.2 },
];

export const EQ_PERIOD = 21 * 29 * 17;

const TWO_PI = Math.PI * 2;
const SPAN = EQ_HEIGHT - EQ_MIN;

function barHeight(tick: number, period: number, phase: number): number {
    const angle = (TWO_PI * tick) / period + phase;
    // Fundamental + subtle second harmonic gives a livelier, less mechanical bounce; max |raw| <= 1.2.
    const raw = Math.sin(angle) + 0.2 * Math.sin(2 * angle + 0.7);
    const normalized = Math.max(0, Math.min(1, (raw + 1.2) / 2.4));
    return EQ_MIN + normalized * SPAN;
}

/** Smooth bar heights for the `tick`-th step (any integer; wraps cleanly on negative ticks). */
export function equalizerHeights(tick: number): [number, number, number] {
    const t = Math.floor(tick);
    return [
        barHeight(t, BARS[0].period, BARS[0].phase),
        barHeight(t, BARS[1].period, BARS[1].phase),
        barHeight(t, BARS[2].period, BARS[2].phase),
    ];
}
