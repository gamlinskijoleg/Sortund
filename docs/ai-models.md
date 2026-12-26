# AI models

Measured on a hand-labelled benchmark of 500 tracks of the owner's library (see [Benchmark](#benchmark));
figures are from its test half, 253 tracks, while settings are chosen on the other half. The halves came
later than some of the work: 32 test tracks had already helped to choose the year sources and the theme
threshold, and 175 are in the training data of the genre model. Without them the figures hold: year 91 %, genre
78 %, vocal label 77 %, lyrics 94 %, language 96 %, top theme 47 % (`score_benchmark --untuned`, the genre on
its "untrained tracks" line).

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

How models reach the worker:

- **ONNX models** (the theme model, Discogs-EffNet with its heads) live in one Hugging Face repository,
  [gamlinskijoleg/sortund-models](https://huggingface.co/gamlinskijoleg/sortund-models). The worker downloads the
  version named by `MODELS_REVISION` (`app/ml/models.py`) on the first start and keeps it in its cache volume.
- **Own small models** (genre, voice gender; under 200 KB) are in git next to the code that uses them. Genre
  versions trained later in the admin panel are stored in PostgreSQL.

To release new ONNX models, put the complete set into `apps/ai-worker/data/models/` (`themes_nli/` is built by
`uv run python -m scripts.prepare_theme_model`, `essentia/` comes from essentia.upf.edu), publish it under the
next tag and set that tag in `MODELS_REVISION`; a normal deploy then ships it, and a rollback brings the old
version back:

```bash
cd apps/ai-worker
uv run hf upload gamlinskijoleg/sortund-models data/models . --delete "*"
uv run hf repos tag create gamlinskijoleg/sortund-models v2
```

## Genre model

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
`scripts/benchmark.py` runs the current pipeline on the files in `SORTUND_MUSIC` (default: the user's
_Music_ folder) as the app sends them (30 s from the middle,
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
