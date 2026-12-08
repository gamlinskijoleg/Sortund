import { z } from "zod";

/**
 * Rows of an `UPDATE … RETURNING` run through `DataSource.query`: the Postgres driver returns
 * `[rows, affectedCount]` there, plain `rows` elsewhere. Each row is checked against `row`.
 */
export function returnedRows<S extends z.ZodType>(result: unknown, row: S): z.output<S>[] {
    const rows = Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result;
    return z.array(row).parse(rows);
}
