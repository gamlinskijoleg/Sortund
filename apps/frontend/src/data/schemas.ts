/** Shapes of JSON stored in SQLite columns and exchanged through sync, checked when read back. */
import { z } from "zod";

import { EDITABLE_FIELDS, SMART_FIELDS, SMART_OPS, TAG_CATEGORIES } from "./types";

export const stringListSchema = z.array(z.string());

export const tagDetailsSchema = z.array(
    z.object({ label: z.string(), category: z.enum(TAG_CATEGORIES), confidence: z.number() })
);

export const editableFieldsSchema = z.array(z.enum(EDITABLE_FIELDS));

const smartConditionSchema = z.object({
    field: z.enum(SMART_FIELDS),
    op: z.enum(SMART_OPS),
    value: z.union([z.string(), z.number(), z.boolean()]),
    value2: z.number().optional(),
});

const matchSchema = z.enum(["all", "any"]);

export const smartRulesSchema = z.object({
    match: matchSchema,
    groups: z.array(z.object({ match: matchSchema, conditions: z.array(smartConditionSchema) })),
});

/** Parses a JSON column; undefined when it is empty, not JSON, or not of the expected shape. */
export function parseJson<S extends z.ZodType>(
    value: string | null,
    schema: S
): z.output<S> | undefined {
    if (!value) return undefined;
    let raw: unknown;
    try {
        raw = JSON.parse(value);
    } catch {
        return undefined;
    }
    const parsed = schema.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
}

export const nameLookupSchema = z.object({
    query: z.string(),
    artist: z.string().optional(),
    title: z.string().optional(),
    fromSeries: z.boolean().optional(),
    isCover: z.boolean().optional(),
});
