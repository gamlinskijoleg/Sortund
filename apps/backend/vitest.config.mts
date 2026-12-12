import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

/**
 * Unit tests (test/*.spec.ts). NestJS 12 packages are ESM-only, which Vitest loads natively.
 * esbuild does not emit decorator metadata, and Nest's dependency injection reads it, so
 * TypeScript is compiled with SWC (the setup the NestJS docs recommend for Vitest).
 */
export default defineConfig({
    plugins: [swc.vite({ module: { type: "es6" } })],
    test: {
        globals: true,
        environment: "node",
        include: ["test/**/*.spec.ts"],
        clearMocks: true,
        coverage: {
            enabled: true,
            provider: "v8",
            include: ["src/**/*.ts"],
            reportsDirectory: "coverage",
        },
    },
});
