import js from "@eslint/js";
import eslintConfigPrettier from "eslint-config-prettier/flat";
import turboPlugin from "eslint-plugin-turbo";
import globals from "globals";
import tseslint from "typescript-eslint";

/**
 * Shared ESLint config of the monorepo: type-aware strict TypeScript rules.
 * Formatting is Prettier's job (`prettier --check` in CI); eslint-config-prettier switches off the
 * rules that would fight it.
 *
 * @param {string} tsconfigRootDir folder of the package's tsconfig.json (`import.meta.dirname`)
 * @returns {import("eslint").Linter.Config[]}
 */
export function config(tsconfigRootDir) {
    return [
        { ignores: ["dist/**", "coverage/**"] },
        { linterOptions: { reportUnusedDisableDirectives: "error" } },
        js.configs.recommended,
        ...tseslint.configs.strictTypeChecked,
        {
            languageOptions: {
                globals: globals.node,
                parserOptions: {
                    // vitest.config.mts and friends sit at the package root, outside tsconfig.json.
                    projectService: { allowDefaultProject: ["*.mts"] },
                    tsconfigRootDir,
                },
            },
            plugins: { turbo: turboPlugin },
            rules: {
                "turbo/no-undeclared-env-vars": "error",
                // No `as`: values of unknown shape are checked (zod schemas, type guards), not asserted.
                // `as const` stays allowed.
                "@typescript-eslint/consistent-type-assertions": [
                    "error",
                    { assertionStyle: "never" },
                ],
                // Numbers in template strings are fine (durations, counts in log lines).
                "@typescript-eslint/restrict-template-expressions": [
                    "error",
                    { allowNumber: true },
                ],
                // `onPress={() => setOpen(true)}` is the normal React/callback idiom.
                "@typescript-eslint/no-confusing-void-expression": [
                    "error",
                    { ignoreArrowShorthand: true },
                ],
                // NestJS modules are empty classes that carry a decorator.
                "@typescript-eslint/no-extraneous-class": ["error", { allowWithDecorator: true }],
                // tsconfig has noUncheckedIndexedAccess: byte and regex-group parsers (ID3, fragments, titles)
                // index after a length check, and `!` there is the explicit, reviewed claim the flag asks for.
                "@typescript-eslint/no-non-null-assertion": "off",
            },
        },
        // Plain JS (config files, Expo config plugins, the admin panel script) is outside every
        // tsconfig, so it gets the syntax rules only, as typescript-eslint recommends.
        { files: ["**/*.{js,mjs,cjs}"], ...tseslint.configs.disableTypeChecked },
        eslintConfigPrettier,
    ];
}
