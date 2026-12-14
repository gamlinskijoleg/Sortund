# `@repo/eslint-config`

Shared ESLint config for the monorepo: `config(tsconfigRootDir)` returns typescript-eslint
`strictTypeChecked` with the repo's rules, type-aware linting for TypeScript and syntax-only rules for plain
JS, and eslint-config-prettier (formatting is Prettier's job). Used by `apps/frontend`, `apps/backend` and
the root `eslint.config.mjs` (root files and `packages/*`), always with `--max-warnings 0`.
