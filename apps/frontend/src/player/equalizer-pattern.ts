/**
 * Heights of the "now playing" equaliser bars. The bars jump between these heights a few times a
 * second instead of being animated every frame: on a 120 Hz screen a smooth loop redrew the window
 * on every frame (about one CPU core on a Pixel 9 Pro), a few steps per second cost almost nothing.
 */

/** Height of the equaliser and of its bars at full scale (dp). */
export const EQ_HEIGHT = 14;

/** How long each step is shown (ms): about 11 steps per second. */
export const EQ_STEP_MS = 90;

/** Heights while paused: uneven bars stay recognisable instead of turning into dots. */
export const EQ_REST: readonly [number, number, number] = [8, 13, 6];

/** One loop per bar, out of phase with each other so the bars do not move together. */
const PATTERNS: readonly (readonly number[])[] = [
    [6, 10, 14, 11, 7, 4, 8, 12, 9, 5, 10, 13, 8, 6, 11, 5],
    [12, 8, 5, 9, 13, 14, 10, 6, 8, 12, 7, 4, 9, 14, 11, 13],
    [4, 7, 10, 13, 9, 6, 4, 8, 11, 14, 10, 7, 5, 9, 12, 6],
];

/** Bar heights for the `tick`-th step (any non-negative integer; the pattern repeats). */
export function equalizerHeights(tick: number): [number, number, number] {
    const at = (bar: number) => {
        const pattern = PATTERNS[bar] ?? [];
        const i = ((Math.floor(tick) % pattern.length) + pattern.length) % pattern.length;
        return pattern[i] ?? EQ_HEIGHT;
    };
    return [at(0), at(1), at(2)];
}
