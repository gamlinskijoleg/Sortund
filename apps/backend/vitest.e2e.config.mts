import { defineConfig, mergeConfig } from "vitest/config";
import unit from "./vitest.config.mts";

/** End-to-end tests (test/*.e2e-spec.ts): the whole app over HTTP, needs a database. */
export default mergeConfig(
    unit,
    defineConfig({ test: { include: ["test/**/*.e2e-spec.ts"], coverage: { enabled: false } } })
);
