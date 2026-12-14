# AGENTS.md - rules for coding agents working on Sortund

Sortund is a diploma project: a mobile music manager that analyses a local music library with ML.
Read `README.md` for the architecture.

```
apps/frontend   Expo SDK 58 / React Native app (TypeScript, SQLite, expo-router)
apps/backend    NestJS + PostgreSQL (TypeORM migrations), admin panel in apps/backend/public/admin
apps/ai-worker  FastAPI + ONNX (AST tagger, NLI text model), own genre model, Whisper
packages/*      shared ESLint / Jest (frontend) / Prettier config
```

## 1. Versioning - automatic, do not touch

- The APK version is set by CI (`.github/workflows/pipeline.yml`, job `android-build`):
  `1.0.<run number + 100>`, and that number is also the Android `versionCode`. Every build therefore installs over the previous one.
  **Do not** set `android.versionCode` / `expo.version` by hand and do not bump versions in commits.
- Do not change the release tag format `android-vX.Y.Z` (`.github/workflows/pipeline.yml`): the
  in-app updater (`apps/frontend/src/updates/release.ts`) parses it and uses `Z` as the versionCode.
- Genre-model versions (`apps/ai-worker/app/ml/genre_models/vN.*`) are created by training; never
  overwrite an existing `vN`.

## 2. Before committing

```bash
pnpm check-types && pnpm lint && pnpm test      # whole monorepo (Turborepo)
cd apps/ai-worker && uv run ruff check . && uv run black . && uv run pytest
```

- Lint is blocking: ESLint (`@repo/eslint-config`, typescript-eslint `strictTypeChecked`) runs with
  `--max-warnings 0` in every app and, through the root `eslint.config.mjs`, on root files and `packages/*`;
  ruff (`apps/ai-worker/pyproject.toml`) selects
  `ALL` rules minus a short, commented ignore list. Fix the code instead of adding `noqa` /
  `eslint-disable`; when a suppression is unavoidable, say why on the same line.
- No `as` type assertions in TypeScript (`as const` is fine) - ESLint rejects them. Data of unknown
  shape (API responses, JSON in SQLite, raw SQL rows) is checked with zod schemas or type guards
  (`src/utils/guards.ts`, `apps/backend/src/common/types/`); frontend tests use `jest.requireMock<T>()` /
  `jest.requireActual<T>()` instead of `require(...) as T`.
- Test runners: the frontend uses Jest (jest-expo preset), the backend Vitest (`vitest.config.mts`,
  TypeScript compiled by SWC so Nest's decorator metadata exists; NestJS 12 packages are ESM-only,
  which Vitest loads natively). Backend mocks are `vi.fn()`; e2e tests: `pnpm --filter backend test:e2e`.
- The husky pre-push hook runs all tests; lint-staged (`lint-staged.config.mjs`) fixes staged files:
  ESLint (from the file's app, with that app's config) and Prettier, and for Python ruff + Black from the worker's locked environment (`uv run`), each Python
  project (`apps/ai-worker`, `ops`) with its own `pyproject.toml`.
- Formatter versions are pinned in one place: Prettier settings in `packages/prettier-config`
  (`"prettier": "@repo/prettier-config"` in the root `package.json`), the Prettier version in the
  pnpm `catalog:`, Black `==` in `apps/ai-worker/pyproject.toml`. Do not add other `.prettierrc` files.
  ESLint does not run Prettier (no eslint-plugin-prettier); CI checks formatting with `prettier --check .`.
- Commit messages: Conventional Commits (`feat(frontend): ...`, `fix(backend): ...`, `ci: ...`).
- **Never** add `Co-Authored-By` or any AI attribution to commits, PRs or files.
- The owner commits straight to `main`. A push to `main` **deploys** (see section 6) - do not push unless asked.
- Never commit secrets: `.env`, keystores (`*.jks`), tokens. `apps/ai-worker/data/` (GTZAN) and
  `apps/ai-worker/app/ml/model/` (ONNX models) are git-ignored on purpose.

## 3. Dependencies (pnpm 11, hoisted node_modules)

- Node 26 (Active LTS), the major in `.node-version`: CI reads that file (`node-version-file`), the
  backend image is `node:26-alpine`, `@types/node` stays on the same major. Change all three together.
- Every dependency must be declared in the right `package.json` **and** in `pnpm-lock.yaml`. CI and the
  Docker build use `--frozen-lockfile`; a package that only exists in your local `node_modules`
  compiles locally and breaks the deploy (this already happened with `@types/multer`).
- Add Expo packages with `npx expo install <pkg>` from `apps/frontend` (picks SDK-compatible versions).
- Known Windows glitch: `ERR_PNPM_ENOENT ... eslint-module-utils_tmp_*` -> delete
  `node_modules/eslint-module-utils*` and run `pnpm install` again; then check that `package.json`
  really contains the new dependency.
- Python: `uv add <pkg>` in `apps/ai-worker` (updates `uv.lock`).

## 4. Frontend rules

- Expo SDK 58 APIs changed a lot - check the installed `.d.ts` files or the v58 docs, not memory.
  File I/O uses the new `expo-file-system` API (`File`, `Directory`, `Paths`); `File.write()` is async -
  use `writeSync` when the file is read right after.
- `android/` is generated (`expo prebuild`) and git-ignored. Native changes go into `app.json` or a config
  plugin in `apps/frontend/plugins/` (e.g. `with-release-signing.js`).
- Adding a native module (anything with Android code) requires a new APK - mention it to the user.
- After adding/renaming routes in `src/app`, typed routes in `.expo/types` are stale; they regenerate on
  `expo start`. CI type-checks without them, so routes must still type-check as plain strings.
- Every UI string goes through `useT()` / `t()`; add the key to **both** `src/i18n/en.ts` and
  `src/i18n/uk.ts` (the Ukrainian dictionary is type-checked against the English keys).
- Reanimated shared values: always `.get()` / `.set()`, never `.value`. The app is built with the React
  Compiler, which treats `x.value` inside a closure as a memo dependency and reads it during render
  (Reanimated warns, and the value is read on every re-render). No dependency arrays for
  `useAnimatedStyle` / `useAnimatedReaction` (web only). `ANDROID_SYNCHRONOUSLY_UPDATE_UI_PROPS` is on
  (`reanimated.staticFeatureFlags` in `apps/frontend/package.json`, native: a new APK).
- Colours come from `useAppTheme()` (light/dark/system) - no hard-coded colours in screens.
- Local SQLite schema changes: append a new entry to `MIGRATIONS` in `src/data/db.ts`
  (never edit an existing migration - installed apps have already run it).
- Pure logic (filters, smart playlists, M3U, ID3, fragment cutting, release parsing) lives outside React
  components and has Jest tests in `apps/frontend/test/`; keep it that way.
- The API base URL comes from `EXPO_PUBLIC_API_URL` (build time). Production:
  `https://olegserver.tailc406cc.ts.net` (Tailscale Funnel -> backend).

## 5. Backend and AI worker rules

- Backend: `synchronize` is off. Every entity change needs a new migration in
  `apps/backend/src/database/migrations/`, added to `MIGRATIONS` in `src/database/migrations.ts`
  (they run automatically on startup; a unit test fails if a file is not listed). Entities are
  registered through `TypeOrmModule.forFeature()` (`autoLoadEntities`), not a file glob.
- New backend env variables: add to `src/config/env.validation.ts`, `apps/backend/.env.example`
  **and** to `~/sortund/backend.env` on the server (otherwise the deployed container fails validation).
  Same for the worker: `app/core/settings.py`, `.env.example`, `~/sortund/worker.env`.
- The worker is called only by the backend (`AI_WORKER_URL`, shared `WORKER_TOKEN`/`AI_WORKER_TOKEN`).
- Analysis results are cached per (fingerprint, genre-model version); changing the result format
  usually means old cache rows lack new fields - handle missing fields on the client.
- Genre model: features are produced by `app/ml/features.py` for both training and inference; if the
  feature vector changes, rebuild `base_dataset.npz` and retrain (`apps/ai-worker/scripts/`) and bump
  the model version. Activation is allowed only if accuracy and macro-F1 are not worse (REQ 75).
- Thresholds in `app/core/settings.py` were calibrated on GTZAN - re-check on real tracks when changing.
- The worker image has no system ffmpeg and no `transformers`: libsndfile reads MP3/FLAC/OGG/WAV, AAC
  (`.m4a`) is decoded with PyAV (`app/ml/features.py`, 16-bit PCM like the old ffmpeg path, so features
  are unchanged) and handed to Shazam as WAV (its Linux core runs the ffmpeg program for AAC). The AST
  fbank is computed with numpy, the NLI tokenizer with `tokenizers`. Do not add code that shells out to
  ffmpeg.

## 6. CI/CD and the server

Single workflow `.github/workflows/pipeline.yml` (push to `main`; PRs run only `changes` + `ci`):

| Push to `main` touching                                      | Jobs                                 | Result                                                                                       |
| ------------------------------------------------------------ | ------------------------------------ | -------------------------------------------------------------------------------------------- |
| anything                                                     | `ci`                                 | lint (ESLint, ruff), `prettier --check`, `black --check`, type-check, tests, e2e, dep audit  |
| `apps/frontend/**`, `packages/**`, frontend deps in lockfile | `android-build` -> `android-release` | Signed APK -> GitHub Releases `android-vX.Y.Z` (in-app updater picks it up), APK size report |
| `apps/backend/**`, `packages/**`, backend deps in lockfile   | `backend-build` -> `backend-deploy`  | Image `:<sha>` -> `sortund-backend` on the server, health-checked                            |
| `apps/ai-worker/**`                                          | `worker-build` -> `worker-deploy`    | Image `:<sha>` -> `ai-worker` on the server, health-checked                                  |

- Release/deploy jobs `need: ci` - a red CI means no APK release and no deploy (the APK is still
  attached to the run as an artifact). Change detection: `.github/scripts/detect-changes.py`.
- `ci` runs the backend e2e tests (`pnpm --filter backend test:e2e`) against a `postgres:17-alpine`
  service container with test-only env values set in the workflow. They boot the real app through
  `configureAndListen` (`src/app.setup.ts`, shared with `main.ts`), so HTTP setup belongs there, not in
  `main.ts`. Locally: a throwaway Postgres container plus the same env variables as the workflow step.
- `ci` also runs ruff/Black on `ops/` and `.github/scripts/` (Python there follows the worker's rules),
  ShellCheck on `ops/*.sh`, and
  `.github/scripts/audit-deps.py`: backend `pnpm audit --prod` (high/critical fail) and pip-audit of the
  worker's runtime deps (any finding fails). Fix by updating the dependency; accept an advisory without a
  fix only via `AUDIT_IGNORE` in `pipeline.yml`, with a comment why. The frontend is not audited (Expo
  build tooling only).
- Dependabot (`.github/dependabot.yml`): weekly grouped PRs per ecosystem, minor/patch and major
  apart; Expo-SDK packages excluded (upgrade the SDK with `npx expo install`). Merging one deploys.
- A ruleset on `main` forbids force-push and branch deletion: never rewrite pushed history.
- Deploys run `ops/deploy-container.sh` on the server (`ssh server 'bash -s' < script`, the server's
  login shell is zsh). A container that fails the health check gets the previous image back (rollback). Backend
  migrations have already run at that point - keep them backward compatible with the previous release.
- Editing `pipeline.yml` or `detect-changes.py` rebuilds and redeploys everything.
- The backend is bound to `127.0.0.1:3000` (app API, public through Tailscale Funnel) and `127.0.0.1:3001`
  (admin panel, admin API, Swagger - tailnet only via `tailscale serve --https=8443`). The public port
  serves an allowlist of route prefixes (`src/common/http/public-surface.ts`); a new controller the app
  needs must be added there, everything else stays admin-only. Never expose port 3001 through Funnel.
- Pin third-party actions that receive secrets (e.g. `tailscale/github-action`) to a release SHA.
- Server `olegserver` (SSH alias): containers `sortund-backend`, `sortund-postgres`, `ai-worker` on the
  Docker network `sortund-net`. Runtime secrets: `~/sortund/{backend,postgres,worker}.env` (chmod 600,
  never print their values). ONNX models: `~/sortund/models` (mounted read-only into the worker).
- Logs: containers use the journald log driver (`journalctl CONTAINER_NAME=...`). Telegram alerts:
  `ops/sortund_alerts.py` from cron, secrets in `~/sortund/alert.env`; after changing the script copy it
  to the server (`scp ops/sortund_alerts.py olegserver:sortund/`). Daily Postgres dumps:
  `ops/sortund_backup.py` from cron into `~/sortund/backups` (imports `sortund_alerts.py`, copy both).
  Backend errors must go to stderr (NestJS Logger.error does); worker errors are matched by
  `[ERROR]` / `Traceback`.
- APK signing key: repository secrets `ANDROID_KEYSTORE_*` / `ANDROID_KEY_*`. **Never replace the key** -
  phones would refuse to update the app.
- Unauthenticated GitHub API calls are limited to 60/hour - poll workflow runs at most every few minutes.

## 7. Documentation

- Keep `README.md` in sync with the architecture, deployment and versioning described here.
