# Architecture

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
  accuracy: [AI models](ai-models.md).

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
3. Otherwise the worker runs the pipeline in two stages. The first returns everything but the lyrics'
   themes; the result (`themes: null`), the embedding and the feature vector are cached and the app
   already shows them. The second (`/v1/themes`) adds the themes, the slowest step. The job stays
   _processing_ in between, so a job interrupted by a restart continues with the second stage.
4. The app does not poll. While it has pending jobs and is in the foreground, it keeps one server-sent
   event stream open (`GET /analysis/events`); the backend sends a job with its result each time it
   changes (_queued / processing / done / failed_), and a ping every 25 s. After every (re)connection the
   app asks once for its pending jobs, so nothing is lost while it was away. The backend ends a stream
   after 10 min, and the app reconnects with a fresh access token. Events are passed on in the
   backend's memory: several backend instances would need a shared channel (Postgres `LISTEN/NOTIFY`).
5. When the user's queue is empty the backend sends an Expo push notification.
