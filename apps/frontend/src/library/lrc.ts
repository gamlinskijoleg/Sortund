/** Time-synced lyrics in the LRC format ("[mm:ss.xx] line"), as published by LRCLIB. */

export type LrcLine = { timeMs: number; text: string };

const TIMESTAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const OFFSET = /^\[offset:\s*([+-]?\d+)\s*\]/im;

/** Milliseconds of a TIMESTAMP match: minutes, seconds and an optional fraction. */
function toMs([, min = "", sec = "", frac]: RegExpExecArray): number {
    const fraction = frac ? Number(frac.padEnd(3, "0").slice(0, 3)) : 0;
    return Number(min) * 60_000 + Number(sec) * 1000 + fraction;
}

/**
 * Lines sorted by time. A line may carry several timestamps (a repeated chorus); metadata tags
 * such as [ar:…] are skipped and an [offset:±ms] tag is applied. Empty timed lines are kept as
 * instrumental breaks so the highlight leaves the previous line.
 */
export function parseLrc(lrc: string | undefined | null): LrcLine[] {
    if (!lrc) return [];
    const offset = Number(OFFSET.exec(lrc)?.[1] ?? 0);
    const lines: LrcLine[] = [];
    for (const raw of lrc.split(/\r?\n/)) {
        const stamps = [...raw.matchAll(TIMESTAMP)];
        if (stamps.length === 0) continue;
        const text = raw.replace(TIMESTAMP, "").trim();
        for (const m of stamps) {
            lines.push({ timeMs: Math.max(0, toMs(m) - offset), text });
        }
    }
    return lines.sort((a, b) => a.timeMs - b.timeMs);
}

/** Index of the line being sung at `positionMs`, or -1 before the first line. */
export function activeLineIndex(lines: LrcLine[], positionMs: number): number {
    let lo = 0;
    let hi = lines.length - 1;
    let found = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const line = lines[mid];
        if (line && line.timeMs <= positionMs) {
            found = mid;
            lo = mid + 1;
        } else hi = mid - 1;
    }
    return found;
}
