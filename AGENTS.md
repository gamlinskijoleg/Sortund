# Sortund

Diploma project: a mobile music manager that analyses a local music library with ML. `docs/`
describes the architecture, AI models, development and deployment; read the file a task needs.

| Path             | What                                                      | Rules for agents           |
| ---------------- | --------------------------------------------------------- | -------------------------- |
| `apps/frontend`  | Expo / React Native app (TypeScript, SQLite, expo-router) | `apps/frontend/AGENTS.md`  |
| `apps/backend`   | NestJS + PostgreSQL, admin panel in `public/admin`        | `apps/backend/AGENTS.md`   |
| `apps/ai-worker` | FastAPI + ONNX models, own genre model, catalogue lookups | `apps/ai-worker/AGENTS.md` |
| `.github`        | CI/CD pipeline, versioning, Dependabot                    | `.github/AGENTS.md`        |
| `ops`            | server scripts: deploy, alerts, backups                   | `ops/AGENTS.md`            |
| `packages/*`     | shared ESLint, Jest and Prettier config                   |                            |

Before changing files in a folder from this table, read its `AGENTS.md`.

## Code standards

The codebase is mostly AI-written. Hold it to the bar of a senior big-tech reviewer. Clean up awkward code
only in the functions you change; report the rest.

- Smallest change that solves the task: reuse existing helpers, add no speculative options, layers or
  config, delete dead code you touch.
- Code reads top to bottom on its own: names, function boundaries and types carry the meaning; comments
  explain only a non-obvious why.
- Every edge-case branch is backed by a test or a known real case; a branch nobody can show is real goes.
  Write several meaningful tests per function: real behaviour and real edge cases.
- Take the supported, industry-standard route (official recipe, a newer patch release) over workarounds
  such as experimental flags or shim files.
- Lint is strict and blocking: fix the code. A suppression is the last resort and says why on the same line.
- TypeScript: check data of unknown shape (API responses, JSON in SQLite, raw SQL rows) with zod or type
  guards. ESLint rejects `as` assertions (`as const` is fine).

## Checks and commits

```bash
pnpm check-types && pnpm lint && pnpm test   # includes ruff and pytest of the AI worker
uv run --directory apps/ai-worker black .
```

- Conventional Commits: `feat(frontend): ...`, `fix(backend): ...`, `ci: ...`.
- Commits, PRs and files carry only the owner's authorship: no `Co-Authored-By`, no AI attribution.
- The owner commits straight to `main`, and a push to `main` deploys: push only when asked. Pushed
  history is permanent (a ruleset forbids force-push).
- Versions are set by CI (`.github/AGENTS.md`); leave `version` and `versionCode` fields as they are.

## Dependencies

- Declare every dependency in the right `package.json` and in `pnpm-lock.yaml`: CI and Docker install
  with `--frozen-lockfile`, so a package present only in local `node_modules` breaks the deploy.
- Add Expo packages with `npx expo install <pkg>` from `apps/frontend`, Python packages with `uv add`.
- Node major lives in `.node-version`, the backend image `node:<major>-alpine` and `@types/node`: change
  all three together.
- Windows glitch `ERR_PNPM_ENOENT ... eslint-module-utils_tmp_*`: delete `node_modules/eslint-module-utils*`,
  run `pnpm install` again, then check that `package.json` holds the new dependency.

## Documentation

Agent files hold rules and gotchas only. When a change affects architecture, deployment or versioning,
update the matching file in `docs/`. `README.md` is the front page for people: keep
it short, every figure and example in it real.
