import { defineConfig } from "vitest/config";
import unit from "./vitest.config.mts";

/**
 * End-to-end tests (test/*.e2e-spec.ts): the whole app over HTTP against a real PostgreSQL, whose
 * URL comes from DATABASE_URL (with the other variables of src/config/env.validation.ts).
 * Spread instead of mergeConfig(), which would append to the unit tests' `include`.
 */
export default defineConfig({
    ...unit,
    test: {
        ...unit.test,
        include: ["test/**/*.e2e-spec.ts"],
        coverage: { enabled: false },
        // Boot runs every migration on an empty database.
        hookTimeout: 60_000,
        // Every file uses the same database (shared queue, one active model): run them one by one.
        fileParallelism: false,
    },
});
