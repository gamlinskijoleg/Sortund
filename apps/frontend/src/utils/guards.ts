/** Narrowing helpers for values of unknown shape (JSON, storage, native module payloads). */

export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Type guard for "is one of these literals", e.g. `isOneOf(SORT_KEYS, value)`. */
export function isOneOf<T extends string>(options: readonly T[], value: unknown): value is T {
    return options.some((option) => option === value);
}

/** `Object.keys` that keeps the key type of a record whose keys are known. */
export function typedKeys<K extends string>(record: Partial<Record<K, unknown>>): K[] {
    const keys: K[] = [];
    for (const key in record) {
        if (Object.prototype.hasOwnProperty.call(record, key)) keys.push(key);
    }
    return keys;
}
