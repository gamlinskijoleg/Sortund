# Deployment (GitHub Actions)

One workflow, `.github/workflows/pipeline.yml`, runs on every push to `main` (and on pull requests,
where it only runs the checks):

| Job                                  | Runs when                                                    | Result                                                                                                                            |
| ------------------------------------ | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `ci`                                 | always                                                       | lint (ESLint, ruff), `prettier --check`, `black --check`, type-check, tests (Jest, Vitest, pytest), backend e2e, dependency audit |
| `android-build` -> `android-release` | `apps/frontend/**`, `packages/**`, frontend deps in lockfile | Signed release APK published on the **Releases** page (`android-v1.0.<code>`), size report                                        |
| `backend-build` -> `backend-deploy`  | `apps/backend/**`, `packages/**`, backend deps in lockfile   | Image `sortund-backend:<sha>` -> restarted on the server, health-checked, rolled back on failure                                  |
| `worker-build` -> `worker-deploy`    | `apps/ai-worker/**`                                          | Image `ai-worker:<sha>` -> restarted on the server, health-checked, rolled back on failure                                        |

`.github/scripts/detect-changes.py` decides what changed. The app's tests and `.md` files do not count, as they
are not in the APK; for `pnpm-lock.yaml` it compares the
per-app `importers` blocks, so a backend-only dependency change does not ship a new APK. Builds run in
parallel with `ci`, but nothing is published or deployed unless `ci` passed. Both deploy jobs run
`ops/deploy-container.sh` on the server over SSH: it pulls the new image, replaces
the container, waits for its health URLs and starts the previous image again if they never answer.
After a healthy deploy the image is also tagged `:latest`; the server keeps the previous image for rollback. Changing the workflow
itself rebuilds and redeploys everything. Manual run: _Actions -> CI/CD -> Run workflow_ (choose what to
build).

Checks beyond lint and tests, all in `ci` (so they also gate releases and deploys):

1. ruff and Black also cover the server scripts in `ops/` and the CI helpers in `.github/scripts/`
   (each folder has a `pyproject.toml` that extends the worker's rules); ShellCheck covers `ops/*.sh`.
2. Dependency audit (`.github/scripts/audit-deps.py`, report on the run's summary page):
   `pnpm audit --prod` for the backend fails on high and critical advisories, pip-audit over the
   worker's locked runtime dependencies fails on any finding. The frontend is not audited: its findings are all in
   Expo's build tooling, which is not in the APK. An advisory with no fix yet can be accepted by id in
   `AUDIT_IGNORE` in the workflow. If the audit service is unreachable, the step only warns.
3. Backend end-to-end tests (`apps/backend/test/*.e2e-spec.ts`, `pnpm --filter backend test:e2e`) start
   the whole backend against a throwaway `postgres:17-alpine` service container (the server's image):
   migrations on startup, the public port hiding `/admin` and Swagger, register, login and an
   authenticated route, the validation error shape. Locally they need a Postgres in `DATABASE_URL`, e.g.
   `docker run --rm -d --name sortund-e2e -e POSTGRES_USER=sortund -e POSTGRES_PASSWORD=sortund -e POSTGRES_DB=sortund_e2e -p 55432:5432 postgres:17-alpine`
   with the variables the `ci` job sets.
4. `android-build` writes an APK report to the run's summary page (`.github/scripts/apk-report.py`): size
   and change against the latest release, size by part, the largest files and the manifest permissions.

Dependabot (`.github/dependabot.yml`) checks npm, uv, Docker base images and GitHub Actions every week.
For each it opens one grouped PR with minor and patch updates and separate PRs with major updates
(those may need code changes, so they never hold back the safe ones); npm majors are grouped by
family (NestJS, ESLint, Jest), any other major gets its own PR. Left out: the packages pinned by
the Expo SDK, which move together in one SDK upgrade (`npx expo install expo@^<N> --fix`), and Python
newer than 3.11 for the worker image (locked by `requires-python`). Security alerts and Dependabot
security update PRs are enabled in the repository settings. A ruleset on `main` forbids force-push and
deleting the branch.

Images: the backend image holds only the backend's production dependencies (`pnpm deploy --prod`), not
the whole workspace. The worker image is `python:3.11-slim` and runs on its system Python 3.11.x
(`requires-python = ">=3.11.9,<3.12"`, CI tests on 3.11.9); uv is pinned by version and digest in
`apps/ai-worker/Dockerfile` and keeps no download cache in the image. It has no system ffmpeg: `.m4a`
(AAC) is decoded with PyAV, which bundles the FFmpeg libraries.

In production the backend, PostgreSQL and the AI worker run as containers on one private Docker network with
memory limits. Only the app API is public; runtime secrets stay on the server and are not stored in GitHub.
`ops/` holds what runs next to them:

- `deploy-container.sh` - replaces a container and rolls back when the new one does not become healthy;
- `sortund_alerts.py` - sends new error lines and unexpected restarts of the containers to Telegram;
- `sortund_backup.py` - a daily `pg_dump`, checked with `pg_restore --list`: the newest 14 dumps and the
  newest one of each of the last 6 months are kept, a failed backup is reported to Telegram.

APK signing uses the repository secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`; without them the APK is signed with the debug key.
The version code is the workflow run number + 100 (the offset continues the numbering of the old
`release-android.yml` workflow), so each APK installs over the previous one.
The app checks GitHub Releases on start and offers to install a newer APK.
