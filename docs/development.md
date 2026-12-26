# Development

Requires Node 26 (the version in `.node-version`; CI and the backend image use the same major),
pnpm 11 and, for the AI worker, uv.

```bash
pnpm install
pnpm dev                       # all apps (Turborepo)
pnpm check-types && pnpm lint && pnpm test
```

Formatting and lint rules are shared: ESLint, Jest and Prettier configs live in `packages/*`
(`@repo/prettier-config` is referenced from the root `package.json`, the Prettier version comes from the
pnpm catalog), Python uses ruff and Black pinned in `apps/ai-worker/pyproject.toml`. ESLint
(`@repo/eslint-config`: typescript-eslint `strictTypeChecked`) runs in each app with its own
`eslint.config.mjs`, and a root config covers the root files and `packages/*`; it does not format,
Prettier does (`prettier --check .` in CI). The pre-commit hook (`lint-staged.config.mjs`) runs ESLint,
Prettier, ruff and Black on staged files with the same versions as CI.

Rules for coding agents: `AGENTS.md` in the root and in `apps/*`, `.github` and `ops` (each folder's
`CLAUDE.md` imports it).

Environment examples: `apps/backend/.env.example`, `apps/ai-worker/.env.example`,
`apps/frontend/.env.example` (`EXPO_PUBLIC_API_URL` must point to the backend).

The mobile app uses native modules (secure store, notifications, document picker, sharing), so the dev
client must be rebuilt after pulling: `pnpm --filter frontend android`. Debug builds are installed as a
separate app, `com.sortund.dev` ("Sortund Dev", `apps/frontend/plugins/with-dev-variant.js`), so they can
sit next to the release APK (`com.sortund`, release key) without uninstalling it. Building locally needs
the Android SDK (`ANDROID_HOME`) with platform-tools, the compileSdk platform, build-tools and the NDK.

Admin access: list the e-mail in `ADMIN_EMAILS` of the backend, register in the app (or sign in) and open
`http://localhost:3001/admin/`. The public port returns 404 for `/admin`, and in production the
admin port is reachable only over a private network.
