<div align="center">

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/cassette-still.svg">
  <img width="440" src="docs/images/cassette.svg" alt="A cassette labelled Sortund, your music, sorted">
</picture>

# Sortund

An Android player that listens to the music files on your phone and works out what they are.

[![Release](https://img.shields.io/github/v/release/gamlinskijoleg/Sortund?display_name=release&label=release&color=525252&labelColor=0a0a0a)](https://github.com/gamlinskijoleg/Sortund/releases/latest)
[![Build](https://img.shields.io/github/actions/workflow/status/gamlinskijoleg/Sortund/pipeline.yml?branch=main&label=build&color=525252&labelColor=0a0a0a)](https://github.com/gamlinskijoleg/Sortund/actions/workflows/pipeline.yml)
[![Models](https://img.shields.io/badge/models-Hugging_Face-525252?labelColor=0a0a0a)](https://huggingface.co/gamlinskijoleg/sortund-models)
[![License](https://img.shields.io/badge/license-MIT-525252?labelColor=0a0a0a)](LICENSE)

<a href="https://github.com/gamlinskijoleg/Sortund/releases/latest"><img height="48" src="docs/images/get-apk.svg" alt="Get the APK"></a>

</div>

![The library, one track's analysis, filters and listening statistics](docs/images/screenshots.png)

## From a file to a song

Downloaded music arrives with names nobody would choose. These four files are from the test phone, with what
Sortund made of them:

| On the phone                                              | In the library                                                              | What it heard                                             |
| --------------------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------- |
| `Fly Me To The Moon (2008 Remastered).mp3`                | **Fly Me to the Moon (feat. Count Basie and His Orchestra)**, Frank Sinatra | jazz, calm, a male voice, piano, a song of love and faith |
| `Guns N Roses - Knockin On Heavens Door (Visualizer).mp3` | **Knockin' On Heaven's Door**, Guns N' Roses                                | hard rock, aggressive, electric guitar, struggle          |
| `a-ha - Take On Me (Lyrics).mp3`                          | **Take On Me**, a-ha                                                        | pop, energetic and happy, synthesizer, love, loneliness   |
| `Muse - Starlight [Official Music Video].mp3`             | **Starlight**, Muse                                                         | alternative rock, sad and calm, love, nostalgia           |

The first file does not even name its singer. All of it becomes filters, smart playlists and "more like this".

Playing, searching, playlists and statistics work offline and without an account. An account adds the analysis
and keeps the library in step between phones. The app speaks English and Ukrainian.

## How it listens

```mermaid
sequenceDiagram
    participant App as Phone (Expo, SQLite)
    participant API as Backend (NestJS, PostgreSQL)
    participant AI as AI worker (FastAPI, ONNX)
    App->>API: 30 seconds from the middle of the track
    API->>AI: whose recording is this?
    AI-->>API: acoustic fingerprint
    alt someone's phone already asked about it
        API-->>App: the stored answer, free of the monthly limit
    else a new recording
        API->>AI: analyse it
        AI-->>API: genre, mood, voice, instruments, lyrics, themes, tempo, key
        API-->>App: the answer, and a push when the queue is empty
    end
```

The worker combines catalogues (Shazam, Apple Music, Deezer, LRCLIB) with models that hear the audio itself:
Discogs-EffNet, a genre classifier trained for this project and a language model that reads the lyrics.

## How often it is right

Checked against 500 tracks labelled by hand. Half of them were kept aside, no setting was ever tuned on them, and
these figures are from that half:

| Right in            | Before December 2026 | Now  |
| ------------------- | -------------------- | ---- |
| Release year        | 12 %                 | 91 % |
| Genre               | 43 %                 | 83 % |
| Voice               | 40 %                 | 78 % |
| Lyrics found        | 74 %                 | 95 % |
| Language            | 74 %                 | 96 % |
| Theme of the lyrics | 22 %                 | 48 % |

Themes are still the weak spot. The method, the models and their licenses are in [AI models](docs/ai-models.md).

## Worth opening

| If you wonder                                          | Look at                                                                                                            |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| how a queue works with nothing but PostgreSQL          | [`analysis.processor.ts`](apps/backend/src/analysis/analysis.processor.ts)                                         |
| what happens when a stolen refresh token is used twice | [`auth.service.ts`](apps/backend/src/auth/auth.service.ts) and [its tests](apps/backend/test/accounts.e2e-spec.ts) |
| how a messy file name turns back into a song           | [`title-parser.ts`](apps/frontend/src/library/title-parser.ts), checked on 996 real names                          |
| why a retrained model that got worse never goes live   | [`models.service.ts`](apps/backend/src/models/models.service.ts)                                                   |
| who puts the old version back when a deploy fails      | [`deploy-container.sh`](ops/deploy-container.sh)                                                                   |

## Run it yourself

You need Node 26, pnpm 11, [uv](https://docs.astral.sh/uv/), Docker for the database, the Android SDK and a connected
phone or a running emulator.

```bash
docker run -d --name sortund-db -e POSTGRES_PASSWORD=password -e POSTGRES_DB=sortund -p 5432:5432 postgres:17-alpine
cp apps/backend/.env.example apps/backend/.env
cp apps/frontend/.env.example apps/frontend/.env
adb reverse tcp:3000 tcp:3000    # lets the phone or the emulator reach the backend
pnpm install
pnpm dev                         # the backend, the AI worker and the app
```

The first start of the worker downloads about 600 MB of models. `GET /` on the backend answers "Sortund is listening"
when it is up.

More: [architecture](docs/architecture.md) | [AI models](docs/ai-models.md) | [development](docs/development.md) |
[deployment](docs/deployment.md)

---

<div align="center">
<sub>
A diploma project by <a href="https://github.com/gamlinskijoleg">Oleg Gamlinskij</a>. The code is under the
<a href="LICENSE">MIT license</a>; the Essentia models it downloads are for non-commercial use (CC BY-NC-SA 4.0).
</sub>
</div>
