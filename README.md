# Sortund

**Sortund** is a mobile music manager that analyses the user's local music library with machine learning
and organises it by genre, mood, language, themes, tempo and key.

## Architecture

```
Mobile app (Expo) --HTTPS--> Backend (NestJS + PostgreSQL) --HTTP--> AI worker (FastAPI)
  SQLite library              auth, queue, limits, cache,              Shazam, Deezer, LRCLIB,
  player, playlists           sync, admin panel, Swagger               Discogs-EffNet + own genre model
```

- **Mobile app** (`apps/frontend`) - scans the device's _Music_ folder into local SQLite (works offline),
  plays music, cuts a fragment of up to 30 s of each track and sends it to the backend for analysis.
  Search, filters, sorting, playlists, smart playlists, statistics and settings all run on the device.
- **Backend** (`apps/backend`) - JWT auth with one-time refresh tokens and per-device sessions, roles,
  monthly analysis limits, a PostgreSQL-backed analysis queue, a result cache keyed by acoustic
  fingerprint + model version, similarity search, cross-device sync, push notifications, the genre-model
  registry and the admin web panel (`/admin`). OpenAPI docs at `/api/docs`. The app API and the admin
  part listen on separate ports (`PORT` 3000 and `ADMIN_PORT` 3001); the admin panel, admin API and
  Swagger answer only on the admin port. Logins are rate-limited per IP and per account (temporary lock
  after 5 wrong passwords, growing up to 60 min; the trade-off: anyone who knows an e-mail can lock that
  account for up to an hour). Sync is "last write wins" per track and playlist; an incremental download
  (`since`) returns what reached the server after that time, including edits made offline earlier. When
  a different account signs in on a phone that holds another account's favourites, tags, edits and
  playlists, the app asks whether to add them to the new account or start clean.
- **AI worker** (`apps/ai-worker`) - recognises the track (Shazam fingerprint; the app's cleaned
  artist/title when not recognised), takes the release year and the catalogue's genre from Apple Music
  (through Shazam) and Deezer, runs Discogs-EffNet on the fragment (styles, vocals, moods, instruments
  and the embedding of the **own genre classifier**), finds LRCLIB lyrics (time-synced when available),
  their language and, with a multilingual zero-shot NLI model, their themes. DSP gives BPM and key. It
  also answers the online name check (`/v1/lookup-names`: YouTube Music, Deezer). Models and measured
  accuracy: [AI models](#ai-models).

## Track names

Downloaded files are messy ("a-ha - Take On Me (Lyrics)" with the artist tag "Vibe Music"). The app
cleans names offline at scan time (`apps/frontend/src/library/title-parser.ts`: video noise, versions,
feat., covers, anime uploads, transliterations...). Names it cannot split with confidence are sent, for
signed-in users, to `POST /analysis/names`; the backend caches answers for everyone and asks the worker,
which only confirms or swaps the app's split, or splits a glued name when a catalogue song matches both
halves. Accuracy is measured on a golden set of ~1000 real files
(`apps/frontend/test/fixtures/title-golden.json`): ~91 % offline, ~95 % with the online check.

## Analysis flow

1. The app cuts a fragment (MP3/FLAC/Ogg by byte range, WAV with a patched header; M4A is sent whole if
   it is 12 MB or less) and uploads it to `POST /analysis/jobs`. The backend checks the monthly limit
   and queues it.
2. The queue consumer asks the worker for the fingerprint. If the same recording was already analysed
   with the active model, the cached result is returned and **does not count towards the limit**.
3. Otherwise the worker runs the full pipeline; the result, the embedding and the feature vector are cached.
4. The app polls job statuses (_queued / processing / done / error_); when the user's queue is empty the
   backend sends an Expo push notification.

## AI models

Measured on a hand-labelled benchmark of 500 tracks of the owner's library (see [Benchmark](#benchmark));
figures are from its test half, which no setting was tuned on:

| Result                     | Source                                                                                                                                                                                                | Measured (test half)                                           |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Artist, title              | Shazam on the fragment, in the app's own Cyrillic spelling when Shazam transliterates it; else the app's cleaned name, checked against YouTube Music                                                  | 98 % right                                                     |
| Year                       | the earliest of Apple Music's date (Shazam), Deezer's for the ISRC and the iTunes search's earliest release of the song (live and sped-up releases left out); else Deezer by name; else the file name | 91 % exact, 95 % within a year                                 |
| Genre                      | 0.7 x the catalogue's genre (Apple Music, else Deezer) + 0.3 x the own model; the own model alone when the catalogue has no sound genre; soundtrack for an instrumental filed as film music           | 83 % right (main or an equally fitting second genre)           |
| Vocals                     | Discogs-EffNet's MTG voice head, overruled by published lyrics; the gender is MTG's head averaged with the own gender model, both over the patches that hold a voice                                  | vocal or instrumental 99 %; label 78 %, gender right on 90 %   |
| Styles, moods, instruments | Discogs-EffNet and its MTG heads (Essentia, CC BY-NC-SA 4.0) on 30 s from the middle of the track                                                                                                     | on the tracks labelled by ear: moods F1 0.67, instruments 0.75 |
| Lyrics, language           | LRCLIB for every track, under the catalogue's and the app's names, with and without version notes; `langdetect`, romaji told by its syllables; no lyrics: the name's letters (kana, і ї є ґ)          | lyrics for 95 % of sung tracks, language 96 %                  |
| Themes                     | `bge-m3-zeroshot-v2.0` (MIT, int8) on the lyrics without repeated lines, at most two themes scoring 0.5 or more                                                                                       | top theme right in 48 %                                        |
| BPM, key                   | DSP (`librosa`)                                                                                                                                                                                       | not measured                                                   |

ONNX files live in `app/ml/model/` (not in git; on the server `~/sortund/models`, mounted read-only):
`themes_nli/` is built by `uv run python -m scripts.prepare_theme_model`; Discogs-EffNet and its heads are
downloaded from essentia.upf.edu into `~/.cache/essentia` (a volume) on the first start unless
`app/ml/model/essentia/` holds them.

### Genre model

|                      |                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------ |
| Features             | Discogs-EffNet embedding (1280 values, averaged over the fragment's 3 s patches)                       |
| Classifier           | multinomial logistic regression, C = 0.1 (chosen by validation)                                        |
| Data                 | GTZAN with the fault-filtered split (Kereliuk, Sturm, Larsen 2015) + the labelled library, 1450 tracks |
| Test split           | no artist in both parts: GTZAN's filtered test list, library artists by hash                           |
| v2 on the test split | **accuracy 0.69, macro-F1 0.60** (GTZAN part 0.79; library part 0.44 against Deezer's genres)          |

The catalogue's genre outweighs the model, because on the library the catalogues agree with each other far
more often (Apple Music and Deezer: 82 % of 34 tracks) than any audio model agrees with them.

Retraining: users' genre fixes are reviewed in the admin panel; approved ones are added to the training
set and a new version is evaluated on the same test split. A version can be activated only if its accuracy
and macro-F1 are not worse than the active one, and only one with the worker's feature size.

The own gender model (`app/ml/gender_model.npz`, logistic regression on the voiced patches' embedding) is
trained on the benchmark's dev half only: `uv run python -m scripts.train_gender_model`.

```bash
# label a library and compute its embeddings, rebuild the base dataset, train the next free vN
cd apps/ai-worker
uv run python -m scripts.label_library_deezer <music dir> data/library/deezer.jsonl
uv run python -m scripts.extract_library_features <music dir> data/library/features.npz
uv run python -m scripts.extract_gtzan_features data/genres data/library/gtzan_effnet.npz
uv run python -m scripts.build_base_dataset data/library <GTZAN fault-filtered split dir>
uv run python -m scripts.train_genre_model --version v3 --tune
```

## Benchmark

`apps/ai-worker/data/benchmark` (not in git: it names the owner's files) holds 500 tracks labelled by
hand: artist, title, year, genre, vocals, language and lyric themes, with the method in its `README.md`.
Tracks split into a dev half for tuning and a test half for reporting, by a hash of the file name.
`scripts/benchmark.py` runs the current pipeline on them as the app sends them (30 s from the middle,
Shazam's answers cached in `recognition.jsonl`, so a rerun needs no Shazam and takes about 30 minutes per
half); `scripts/score_benchmark.py` compares runs:

```bash
cd apps/ai-worker
uv run python -m scripts.benchmark --name my-change --split dev
uv run python -m scripts.score_benchmark base-dev my-change --split dev
```

Against the version before December 2026 (AST, Whisper, MusicBrainz) on the test half: year exact 12 % ->
91 %, genre 43 % -> 83 %, vocal label 40 % -> 78 %, lyrics 74 % -> 95 %, language 74 % -> 96 %, top theme
22 % -> 48 %.

## Development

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
`http://localhost:3001/admin/` locally, or `https://olegserver.tailc406cc.ts.net:8443/admin/` in production
(tailnet only: the device must be connected to Tailscale; the public address returns 404 for `/admin`).

## Deployment (GitHub Actions)

One workflow, `.github/workflows/pipeline.yml`, runs on every push to `main` (and on pull requests,
where it only runs the checks):

| Job                                  | Runs when                                                    | Result                                                                                                                            |
| ------------------------------------ | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `ci`                                 | always                                                       | lint (ESLint, ruff), `prettier --check`, `black --check`, type-check, tests (Jest, Vitest, pytest), backend e2e, dependency audit |
| `android-build` -> `android-release` | `apps/frontend/**`, `packages/**`, frontend deps in lockfile | Signed release APK published on the **Releases** page (`android-v1.0.<code>`), size report                                        |
| `backend-build` -> `backend-deploy`  | `apps/backend/**`, `packages/**`, backend deps in lockfile   | Image `sortund-backend:<sha>` -> restarted on the server, health-checked, rolled back on failure                                  |
| `worker-build` -> `worker-deploy`    | `apps/ai-worker/**`                                          | Image `ai-worker:<sha>` -> restarted on the server, health-checked, rolled back on failure                                        |

`.github/scripts/detect-changes.py` decides what changed; for `pnpm-lock.yaml` it compares the
per-app `importers` blocks, so a backend-only dependency change does not ship a new APK. Builds run in
parallel with `ci`, but nothing is published or deployed unless `ci` passed. Both deploy jobs connect
to the tailnet and run `ops/deploy-container.sh` on the server over SSH: it pulls the new image, replaces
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

Server layout (`olegserver`): containers `sortund-backend`, `sortund-postgres` and `ai-worker` share the
`sortund-net` Docker network (memory limits: backend 1 GB, worker 8 GB, so a leak cannot take the
whole server down); only the backend is public, through Tailscale Funnel
(`https://olegserver.tailc406cc.ts.net`). Runtime secrets are kept on the server in
`~/sortund/{backend,postgres,worker}.env` (chmod 600) and are not stored in GitHub.

### Logs and alerts

Containers log to the systemd journal (`--log-driver journald`), so logs survive the container
re-creation on every deploy and journald rotates them. On the server:

```bash
journalctl CONTAINER_NAME=sortund-backend --since "-1d"      # one service (or: docker logs sortund-backend)
journalctl -p err CONTAINER_NAME=sortund-backend --since today   # backend errors only (NestJS writes them to stderr)
journalctl CONTAINER_NAME=ai-worker -g "ERROR|Traceback" --since "-1d"
```

The worker writes ERROR/CRITICAL to stderr as well, but uvicorn, ONNX Runtime and Postgres also write
routine messages there, so `-p err` alone is noisy for them.

`ops/sortund_alerts.py` runs from the user's crontab every 5 minutes
(`*/5 * * * * /usr/bin/python3 $HOME/sortund/sortund_alerts.py >> $HOME/sortund/alerts.log 2>&1`).
It sends new error lines of the three containers, and containers that stopped or restarted by
themselves, to Telegram (bot token and chat id in `~/sortund/alert.env`, chmod 600). It is copied to
the server by hand: `scp ops/sortund_alerts.py olegserver:sortund/`.

### Database backups

`ops/sortund_backup.py` runs from the same crontab once a day
(`30 3 * * * /usr/bin/python3 $HOME/sortund/sortund_backup.py >> $HOME/sortund/backups.log 2>&1`).
It dumps the database with `pg_dump -Fc` inside `sortund-postgres` (credentials come from the
container's own environment) into `~/sortund/backups/sortund-<UTC time>.dump` (chmod 600), checks the
dump with `pg_restore --list`, keeps the newest 14 dumps plus the newest dump of each of the last 6
months, and sends a Telegram message (same bot as the alerts) when a backup fails. It imports helpers
from `sortund_alerts.py`, so copy both: `scp ops/sortund_backup.py ops/sortund_alerts.py olegserver:sortund/`.
The dumps stay on the server's disk: they protect against bad migrations and deleted data, not against
losing the disk.

Restore (stop the backend first so nothing writes during the restore):

```bash
docker stop sortund-backend
docker exec -i sortund-postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner' \
    < ~/sortund/backups/sortund-<time>.dump
docker start sortund-backend
```

APK signing uses the repository secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`; without them the APK is signed with the debug key.
The version code is the workflow run number + 100 (the offset continues the numbering of the old
`release-android.yml` workflow), so each APK installs over the previous one.
The app checks GitHub Releases on start and offers to install a newer APK.
