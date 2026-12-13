import { isOneOf } from "../common/types/narrowing";

/** Token lifetimes in the environment: a positive number and a unit, e.g. "15m", "7d". */
export const DURATION_PATTERN = /^([1-9]\d*)([dhms])$/;

const UNITS = ["d", "h", "m", "s"] as const;
const UNIT_MS: Record<(typeof UNITS)[number], number> = {
    d: 86_400_000,
    h: 3_600_000,
    m: 60_000,
    s: 1_000,
};

export function durationMs(value: string): number {
    const match = DURATION_PATTERN.exec(value);
    const amount = match?.[1];
    const unit = match?.[2];
    if (!amount || !isOneOf(UNITS, unit)) throw new Error(`Invalid duration: "${value}"`);
    return Number(amount) * UNIT_MS[unit];
}
