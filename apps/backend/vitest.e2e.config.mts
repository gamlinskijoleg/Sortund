import { defineConfig } from "vitest/config";
import unit from "./vitest.config.mts";

/**
 * Every test: the end-to-end ones (test/*.e2e-spec.ts) run the whole app over HTTP against a real
 * PostgreSQL, whose URL comes from DATABASE_URL (with the other variables of
 * src/config/env.validation.ts). The unit tests run along, so the coverage is of both.
 * Spread instead of mergeConfig(), which would append to the unit tests' `include`.
 */
export default defineConfig({
    ...unit,
    test: {
        ...unit.test,
        include: ["test/**/*{.,-}spec.ts"],
        coverage: { ...unit.test?.coverage, enabled: true },
        // Boot runs every migration on an empty database.
        hookTimeout: 60_000,
        // Every file uses the same database (shared queue, one active model): run them one by one.
        fileParallelism: false,
    },
});
