/** Narrowing helpers for values of unknown shape (JSON bodies, raw SQL rows). */

export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Type guard for "is one of these literals". */
export function isOneOf<T extends string>(options: readonly T[], value: unknown): value is T {
    return options.some((option) => option === value);
}

/** A string column of a raw query row (`getRawAndEntities`), or null. */
export function rawString(row: unknown, column: string): string | null {
    if (!isRecord(row)) return null;
    const value = row[column];
    return typeof value === "string" ? value : null;
}

/**
 * One field of a JSON object stored in a `jsonb` column. Nested values are not typed further:
 * a recursive JSON type is too deep for TypeORM's partial-entity types.
 */
export type JsonField = string | number | boolean | null | object;
