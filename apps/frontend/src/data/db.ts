import { log } from "@/utils/logger";
import { openDatabaseSync, type SQLiteBindValue } from "expo-sqlite";
import {
    ANALYSIS_STATUSES,
    SORT_DIRS,
    SORT_KEYS,
    type AnalysisStatus,
    type MusicTrack,
    type Playlist,
    type TrackChanges,
} from "./types";
import {
    editableFieldsSchema,
    nameLookupSchema,
    parseJson,
    smartRulesSchema,
    stringListSchema,
    tagDetailsSchema,
} from "./schemas";
import { effectiveTags } from "../library/track-utils";
import { isOneOf } from "../utils/guards";

const connection = openDatabaseSync("music_player.db");

// ── Schema & migrations ────────────────────────────────────────────────────

const MIGRATIONS: string[] = [
    // v1 — original schema
    `CREATE TABLE IF NOT EXISTS tracks (
        assetId TEXT PRIMARY KEY NOT NULL,
        sourceUri TEXT NOT NULL,
        title TEXT, artist TEXT, album TEXT, artwork TEXT, duration REAL,
        genre TEXT, date TEXT, rating TEXT, analysis_source TEXT, tags TEXT,
        isAnalyzed INTEGER DEFAULT 0, color TEXT NOT NULL, modificationTime INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_tracks_analyzed ON tracks(isAnalyzed);`,
    // v2 — analysis details, user edits, favourites, playlists, listening history, settings
    `ALTER TABLE tracks ADD COLUMN filename TEXT;
    ALTER TABLE tracks ADD COLUMN addedAt INTEGER;
    ALTER TABLE tracks ADD COLUMN fingerprint TEXT;
    ALTER TABLE tracks ADD COLUMN year INTEGER;
    ALTER TABLE tracks ADD COLUMN bpm REAL;
    ALTER TABLE tracks ADD COLUMN musicalKey TEXT;
    ALTER TABLE tracks ADD COLUMN mood TEXT;
    ALTER TABLE tracks ADD COLUMN language TEXT;
    ALTER TABLE tracks ADD COLUMN themes TEXT;
    ALTER TABLE tracks ADD COLUMN instruments TEXT;
    ALTER TABLE tracks ADD COLUMN vocal TEXT;
    ALTER TABLE tracks ADD COLUMN lyrics TEXT;
    ALTER TABLE tracks ADD COLUMN tagDetails TEXT;
    ALTER TABLE tracks ADD COLUMN analysisStatus TEXT DEFAULT 'none';
    ALTER TABLE tracks ADD COLUMN analysisJobId TEXT;
    ALTER TABLE tracks ADD COLUMN analysisError TEXT;
    ALTER TABLE tracks ADD COLUMN modelVersion TEXT;
    ALTER TABLE tracks ADD COLUMN userEdited TEXT;
    ALTER TABLE tracks ADD COLUMN userTags TEXT;
    ALTER TABLE tracks ADD COLUMN removedTags TEXT;
    ALTER TABLE tracks ADD COLUMN isFavourite INTEGER DEFAULT 0;
    ALTER TABLE tracks ADD COLUMN userUpdatedAt INTEGER DEFAULT 0;
    UPDATE tracks SET addedAt = CAST(strftime('%s','now') AS INTEGER) * 1000 WHERE addedAt IS NULL;
    UPDATE tracks SET analysisStatus = 'done' WHERE isAnalyzed = 1;
    CREATE INDEX IF NOT EXISTS idx_tracks_fingerprint ON tracks(fingerprint);
    CREATE INDEX IF NOT EXISTS idx_tracks_status ON tracks(analysisStatus);
    CREATE TABLE IF NOT EXISTS playlists (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        isSmart INTEGER NOT NULL DEFAULT 0,
        rules TEXT, sortBy TEXT, sortDir TEXT, limitCount INTEGER,
        createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS playlist_tracks (
        playlistId TEXT NOT NULL, assetId TEXT NOT NULL, position INTEGER NOT NULL,
        PRIMARY KEY (playlistId, assetId)
    );
    CREATE TABLE IF NOT EXISTS listens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        assetId TEXT NOT NULL, startedAt INTEGER NOT NULL, durationMs INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_listens_started ON listens(startedAt);
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY NOT NULL, value TEXT);`,
    // v3 — signature of the audio data, used to find identical files in different folders
    `ALTER TABLE tracks ADD COLUMN contentHash TEXT;
    CREATE INDEX IF NOT EXISTS idx_tracks_content_hash ON tracks(contentHash);`,
    // v4 — where the lyrics came from ("lrclib" = published text, "whisper" = fragment transcript)
    `ALTER TABLE tracks ADD COLUMN lyricsSource TEXT;`,
    // v5 — a missing artist is stored empty (shown translated) instead of the English placeholder;
    // syncKey() still maps it to the old key, which the server data is keyed by.
    `UPDATE tracks SET artist = NULL WHERE artist = 'Unknown Artist';`,
    // v6 — time-synced lyrics (LRC from LRCLIB) for the full-screen lyrics view
    `ALTER TABLE tracks ADD COLUMN syncedLyrics TEXT;`,
    // v7 — pending online check of a messy file name (JSON request; NULL when not needed)
    `ALTER TABLE tracks ADD COLUMN nameLookup TEXT;`,
    // v8 - custom playlist cover picked by the user (local file URI; not synchronised)
    `ALTER TABLE playlists ADD COLUMN coverUri TEXT;`,
];

let migrated = false;

/**
 * The database, migrated to the latest schema on first use. Every query goes through here, so
 * none can run against an old schema.
 */
function database() {
    if (!migrated) {
        migrate();
        migrated = true;
    }
    return connection;
}

/** Opens and migrates the database up front (app start), so the first query does not wait. */
export function initDatabase() {
    database();
}

function migrate() {
    const db = connection;
    const row = db.getFirstSync<{ user_version: number }>("PRAGMA user_version");
    let version = row?.user_version ?? 0;

    // Databases created by the first app version have the tracks table but user_version 0.
    if (version === 0) {
        const exists = db.getFirstSync<{ name: string }>(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='tracks'"
        );
        if (exists) version = 1;
    }

    for (let v = version; v < MIGRATIONS.length; v++) {
        db.withTransactionSync(() => {
            db.execSync(MIGRATIONS[v]!);
            db.execSync(`PRAGMA user_version = ${v + 1}`);
        });
        log.debug(`SQLite: migrated to schema v${v + 1}`);
    }
}

// ── Key-value settings ─────────────────────────────────────────────────────

export function kvGet(key: string): string | null {
    const db = database();
    return (
        db.getFirstSync<{ value: string | null }>("SELECT value FROM kv WHERE key = ?", key)
            ?.value ?? null
    );
}

export function kvSet(key: string, value: string | null) {
    const db = database();
    if (value === null) db.runSync("DELETE FROM kv WHERE key = ?", key);
    else db.runSync("INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)", key, value);
}

// ── Tracks ─────────────────────────────────────────────────────────────────

type TrackRow = {
    assetId: string;
    sourceUri: string;
    filename: string | null;
    title: string | null;
    artist: string | null;
    album: string | null;
    artwork: string | null;
    duration: number | null;
    genre: string | null;
    date: string | null;
    rating: string | null;
    analysis_source: string | null;
    tags: string | null;
    isAnalyzed: number | null;
    color: string;
    modificationTime: number | null;
    addedAt: number | null;
    fingerprint: string | null;
    year: number | null;
    bpm: number | null;
    musicalKey: string | null;
    mood: string | null;
    language: string | null;
    themes: string | null;
    instruments: string | null;
    vocal: string | null;
    lyrics: string | null;
    tagDetails: string | null;
    analysisStatus: string | null;
    analysisJobId: string | null;
    analysisError: string | null;
    modelVersion: string | null;
    userEdited: string | null;
    userTags: string | null;
    removedTags: string | null;
    isFavourite: number | null;
    userUpdatedAt: number | null;
    contentHash: string | null;
    lyricsSource: string | null;
    syncedLyrics: string | null;
    nameLookup: string | null;
};

const opt = <T>(v: T | null): T | undefined => (v === null ? undefined : v);

/**
 * Columns `updateTrack` may write. Keys are interpolated into SQL, so anything else (e.g. an
 * unexpected key in a synced payload) is dropped. Typed against TrackRow so a new column must be
 * listed here too.
 */
const TRACK_COLUMNS = new Set(
    Object.keys({
        assetId: true,
        sourceUri: true,
        filename: true,
        title: true,
        artist: true,
        album: true,
        artwork: true,
        duration: true,
        genre: true,
        date: true,
        rating: true,
        analysis_source: true,
        tags: true,
        isAnalyzed: true,
        color: true,
        modificationTime: true,
        addedAt: true,
        fingerprint: true,
        year: true,
        bpm: true,
        musicalKey: true,
        mood: true,
        language: true,
        themes: true,
        instruments: true,
        vocal: true,
        lyrics: true,
        tagDetails: true,
        analysisStatus: true,
        analysisJobId: true,
        analysisError: true,
        modelVersion: true,
        userEdited: true,
        userTags: true,
        removedTags: true,
        isFavourite: true,
        userUpdatedAt: true,
        contentHash: true,
        lyricsSource: true,
        syncedLyrics: true,
        nameLookup: true,
    } satisfies Record<keyof TrackRow, true>)
);

/**
 * Columns of the in-memory library. The lyrics (kilobytes per analysed track) are only shown in the
 * track card, so they are loaded on demand instead of with every refresh of the whole library.
 */
type ListRow = Omit<TrackRow, "lyrics" | "syncedLyrics" | "nameLookup">;
const LIST_COLUMNS = [...TRACK_COLUMNS]
    .filter((c) => c !== "lyrics" && c !== "syncedLyrics" && c !== "nameLookup")
    .join(", ");

/** Ids per statement for `IN (...)` lists, well below SQLite's limit on bound parameters. */
const ID_CHUNK = 500;

function chunks<T>(items: T[], size = ID_CHUNK): T[][] {
    const result: T[][] = [];
    for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size));
    return result;
}

const placeholders = (n: number) => Array.from({ length: n }, () => "?").join(",");

function rowToTrack(r: ListRow): MusicTrack {
    return {
        assetId: r.assetId,
        sourceUri: r.sourceUri,
        filename: opt(r.filename),
        title: r.title ?? "",
        artist: r.artist ?? "",
        album: opt(r.album),
        artwork: opt(r.artwork),
        duration: r.duration ?? 0,
        genre: opt(r.genre),
        date: opt(r.date),
        rating: r.rating ? Number(r.rating) : undefined,
        analysis_source: opt(r.analysis_source),
        tags: parseJson(r.tags, stringListSchema),
        isAnalyzed: !!r.isAnalyzed,
        color: r.color,
        modificationTime: opt(r.modificationTime),
        addedAt: opt(r.addedAt),
        fingerprint: opt(r.fingerprint),
        year: opt(r.year),
        bpm: opt(r.bpm),
        musicalKey: opt(r.musicalKey),
        mood: opt(r.mood),
        language: opt(r.language),
        themes: parseJson(r.themes, stringListSchema),
        instruments: parseJson(r.instruments, stringListSchema),
        vocal: opt(r.vocal),
        tagDetails: parseJson(r.tagDetails, tagDetailsSchema),
        analysisStatus: isOneOf(ANALYSIS_STATUSES, r.analysisStatus) ? r.analysisStatus : "none",
        analysisJobId: opt(r.analysisJobId),
        analysisError: opt(r.analysisError),
        modelVersion: opt(r.modelVersion),
        userEdited: parseJson(r.userEdited, editableFieldsSchema),
        userTags: parseJson(r.userTags, stringListSchema),
        removedTags: parseJson(r.removedTags, stringListSchema),
        isFavourite: !!r.isFavourite,
        userUpdatedAt: opt(r.userUpdatedAt),
        contentHash: opt(r.contentHash),
        lyricsSource: opt(r.lyricsSource),
    };
}

export function getCachedTracks(): MusicTrack[] {
    const db = database();
    const startTime = Date.now();
    const rows = db.getAllSync<ListRow>(`SELECT ${LIST_COLUMNS} FROM tracks`);
    log.debug(`SQLite: Fetching ${rows.length} tracks took ${Date.now() - startTime} ms`);
    return rows.map(rowToTrack);
}

export function getTrack(assetId: string): MusicTrack | null {
    const db = database();
    const row = db.getFirstSync<ListRow>(
        `SELECT ${LIST_COLUMNS} FROM tracks WHERE assetId = ?`,
        assetId
    );
    return row ? rowToTrack(row) : null;
}

/** The given tracks (in no particular order); unknown ids are skipped. */
export function getTracksById(assetIds: string[]): MusicTrack[] {
    const db = database();
    return chunks(assetIds).flatMap((ids) =>
        db
            .getAllSync<ListRow>(
                `SELECT ${LIST_COLUMNS} FROM tracks WHERE assetId IN (${placeholders(ids.length)})`,
                ...ids
            )
            .map(rowToTrack)
    );
}

/**
 * A long text column read on demand (left out of the in-memory library). Takes the track rather
 * than its id, so a memoised call (React Compiler) runs again whenever the track was reloaded,
 * e.g. after a re-analysis.
 */
function readText(
    track: Pick<MusicTrack, "assetId">,
    column: "lyrics" | "syncedLyrics"
): string | undefined {
    const row = database().getFirstSync<{ text: string | null }>(
        `SELECT ${column} AS text FROM tracks WHERE assetId = ?`,
        track.assetId
    );
    return row?.text ?? undefined;
}

/** Plain lyrics of a track. */
export const getLyrics = (track: Pick<MusicTrack, "assetId">) => readText(track, "lyrics");

/** Time-synced lyrics (LRC) of a track. */
export const getSyncedLyrics = (track: Pick<MusicTrack, "assetId">) =>
    readText(track, "syncedLyrics");

export type PendingNameLookup = {
    assetId: string;
    title: string;
    artist: string;
    lookup: NonNullable<MusicTrack["nameLookup"]>;
};

/** Tracks whose name still waits for the online check (not analysed, not edited by hand). */
export function getPendingNameLookups(limit = 200): PendingNameLookup[] {
    const db = database();
    return db
        .getAllSync<{
            assetId: string;
            title: string | null;
            artist: string | null;
            nameLookup: string;
        }>(
            `SELECT assetId, title, artist, nameLookup FROM tracks
             WHERE nameLookup IS NOT NULL AND COALESCE(isAnalyzed, 0) = 0 LIMIT ?`,
            limit
        )
        .flatMap((r) => {
            const lookup = parseJson(r.nameLookup, nameLookupSchema);
            return lookup
                ? [{ assetId: r.assetId, title: r.title ?? "", artist: r.artist ?? "", lookup }]
                : [];
        });
}

/**
 * Inserts newly scanned files or refreshes file-derived fields of known ones. Analysis results,
 * user edits, favourites and the "added" date are never overwritten by a rescan.
 */
export async function upsertScannedTracksAsync(tracks: MusicTrack[]) {
    if (tracks.length === 0) return;
    const db = database();
    const now = Date.now();
    await db.withTransactionAsync(async () => {
        const statement = await db.prepareAsync(`
            INSERT INTO tracks (assetId, sourceUri, filename, title, artist, album, artwork, duration,
                                color, modificationTime, addedAt, analysisStatus, isAnalyzed, contentHash,
                                nameLookup)
            VALUES ($assetId, $sourceUri, $filename, $title, $artist, $album, $artwork, $duration,
                    $color, $modificationTime, $addedAt, 'none', 0, $contentHash, $nameLookup)
            ON CONFLICT(assetId) DO UPDATE SET
                sourceUri = excluded.sourceUri,
                contentHash = COALESCE(excluded.contentHash, tracks.contentHash),
                filename = excluded.filename,
                duration = excluded.duration,
                modificationTime = excluded.modificationTime,
                title = CASE WHEN tracks.isAnalyzed = 1 OR instr(COALESCE(tracks.userEdited, ''), '"title"') > 0
                             THEN tracks.title ELSE excluded.title END,
                artist = CASE WHEN tracks.isAnalyzed = 1 OR instr(COALESCE(tracks.userEdited, ''), '"artist"') > 0
                              THEN tracks.artist ELSE excluded.artist END,
                album = CASE WHEN tracks.isAnalyzed = 1 OR instr(COALESCE(tracks.userEdited, ''), '"album"') > 0
                             THEN tracks.album ELSE excluded.album END,
                artwork = COALESCE(tracks.artwork, excluded.artwork),
                nameLookup = CASE WHEN tracks.isAnalyzed = 1
                                    OR instr(COALESCE(tracks.userEdited, ''), '"title"') > 0
                                    OR instr(COALESCE(tracks.userEdited, ''), '"artist"') > 0
                                  THEN NULL ELSE excluded.nameLookup END
        `);
        try {
            for (const t of tracks) {
                await statement.executeAsync({
                    $assetId: t.assetId,
                    $sourceUri: t.sourceUri,
                    $filename: t.filename ?? null,
                    $title: t.title || null,
                    $artist: t.artist || null,
                    $album: t.album || null,
                    $artwork: t.artwork || null,
                    $duration: t.duration || null,
                    $color: t.color,
                    $modificationTime: t.modificationTime || 0,
                    $addedAt: t.addedAt ?? now,
                    $contentHash: t.contentHash ?? null,
                    $nameLookup: t.nameLookup ? JSON.stringify(t.nameLookup) : null,
                });
            }
        } finally {
            await statement.finalizeAsync();
        }
    });
}

/** Stores file signatures computed for tracks scanned before signatures existed. */
export async function setContentHashesAsync(hashes: Map<string, string>) {
    if (hashes.size === 0) return;
    const db = database();
    await db.withTransactionAsync(async () => {
        const statement = await db.prepareAsync(
            "UPDATE tracks SET contentHash = $hash WHERE assetId = $assetId"
        );
        try {
            for (const [assetId, hash] of hashes) {
                await statement.executeAsync({ $hash: hash, $assetId: assetId });
            }
        } finally {
            await statement.finalizeAsync();
        }
    });
}

/** Removes tracks together with their playlist entries. */
export async function deleteTracksByIdAsync(assetIds: string[]) {
    if (assetIds.length === 0) return;
    const db = database();
    await db.withTransactionAsync(async () => {
        for (const ids of chunks(assetIds)) {
            const list = placeholders(ids.length);
            await db.runAsync(`DELETE FROM tracks WHERE assetId IN (${list})`, ...ids);
            await db.runAsync(`DELETE FROM playlist_tracks WHERE assetId IN (${list})`, ...ids);
        }
    });
}

/**
 * Re-points artwork stored under `prefix` (once per install: older versions kept artwork in the
 * cache directory, which the system may empty). `relocate` moves a file and returns its new URI, or
 * null when the file is gone; such a track gets modificationTime 0, so the next scan reads it again
 * and extracts its artwork anew. A track whose file could not be moved keeps its URI and is retried
 * at the next start.
 */
export function relocateArtwork(prefix: string, relocate: (uri: string) => string | null) {
    const db = database();
    const rows = db.getAllSync<{ assetId: string; artwork: string }>(
        "SELECT assetId, artwork FROM tracks WHERE instr(artwork, ?) = 1",
        prefix
    );
    if (rows.length === 0) return;
    log.debug(`Moving ${rows.length} artwork files out of the cache directory`);
    db.withTransactionSync(() => {
        for (const { assetId, artwork } of rows) {
            let uri: string | null;
            try {
                uri = relocate(artwork);
            } catch (error) {
                log.warn(`Could not move the artwork of track ${assetId}`, error);
                continue;
            }
            if (uri) db.runSync("UPDATE tracks SET artwork = ? WHERE assetId = ?", uri, assetId);
            else {
                db.runSync(
                    "UPDATE tracks SET artwork = NULL, modificationTime = 0 WHERE assetId = ?",
                    assetId
                );
            }
        }
    });
}

const JSON_COLUMNS = new Set([
    "tags",
    "themes",
    "instruments",
    "tagDetails",
    "userEdited",
    "userTags",
    "removedTags",
    "nameLookup",
]);
const BOOL_COLUMNS = new Set(["isAnalyzed", "isFavourite"]);

/** Generic partial update; recomputes the effective tag list when tag-related fields change. */
export function updateTrack(assetId: string, changes: TrackChanges) {
    const db = database();
    const next: TrackChanges = { ...changes };
    if ("tagDetails" in changes || "userTags" in changes || "removedTags" in changes) {
        // The fields that are not changed come from the stored row.
        const stored = db.getFirstSync<Pick<TrackRow, "tagDetails" | "userTags" | "removedTags">>(
            "SELECT tagDetails, userTags, removedTags FROM tracks WHERE assetId = ?",
            assetId
        );
        if (!stored) return;
        next.tags = effectiveTags(
            "tagDetails" in changes
                ? changes.tagDetails
                : parseJson(stored.tagDetails, tagDetailsSchema),
            "userTags" in changes ? changes.userTags : parseJson(stored.userTags, stringListSchema),
            "removedTags" in changes
                ? changes.removedTags
                : parseJson(stored.removedTags, stringListSchema)
        );
    }

    const entries = Object.entries(next).filter(([k]) => k !== "assetId" && TRACK_COLUMNS.has(k));
    if (entries.length === 0) return;
    const sets: string[] = [];
    const values: SQLiteBindValue[] = [];
    for (const [key, value] of entries) {
        sets.push(`${key} = ?`);
        if (value === undefined || value === null) values.push(null);
        else if (JSON_COLUMNS.has(key)) values.push(JSON.stringify(value));
        else if (BOOL_COLUMNS.has(key)) values.push(value ? 1 : 0);
        else if (key === "rating" && typeof value === "number") values.push(String(value));
        else if (typeof value === "string" || typeof value === "number") values.push(value);
        else values.push(JSON.stringify(value));
    }
    values.push(assetId);
    db.runSync(`UPDATE tracks SET ${sets.join(", ")} WHERE assetId = ?`, ...values);
}

export function getTracksByStatus(statuses: AnalysisStatus[]): MusicTrack[] {
    const db = database();
    return db
        .getAllSync<ListRow>(
            `SELECT ${LIST_COLUMNS} FROM tracks WHERE analysisStatus IN (${placeholders(statuses.length)})`,
            ...statuses
        )
        .map(rowToTrack);
}

// ── Playlists ──────────────────────────────────────────────────────────────

type PlaylistRow = {
    id: string;
    name: string;
    isSmart: number;
    rules: string | null;
    sortBy: string | null;
    sortDir: string | null;
    limitCount: number | null;
    createdAt: number;
    updatedAt: number;
    deleted: number;
    coverUri: string | null;
};

export function getPlaylists(includeDeleted = false): Playlist[] {
    const db = database();
    const rows = db.getAllSync<PlaylistRow>(
        `SELECT * FROM playlists ${includeDeleted ? "" : "WHERE deleted = 0"} ORDER BY createdAt`
    );
    const tracks = db.getAllSync<{ playlistId: string; assetId: string }>(
        "SELECT playlistId, assetId FROM playlist_tracks ORDER BY playlistId, position"
    );
    const byPlaylist = new Map<string, string[]>();
    for (const t of tracks) {
        const list = byPlaylist.get(t.playlistId) ?? [];
        list.push(t.assetId);
        byPlaylist.set(t.playlistId, list);
    }
    return rows.map((r) => ({
        id: r.id,
        name: r.name,
        isSmart: !!r.isSmart,
        rules: parseJson(r.rules, smartRulesSchema),
        sortBy: isOneOf(SORT_KEYS, r.sortBy) ? r.sortBy : undefined,
        sortDir: isOneOf(SORT_DIRS, r.sortDir) ? r.sortDir : undefined,
        limitCount: r.limitCount ?? undefined,
        trackIds: byPlaylist.get(r.id) ?? [],
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        deleted: !!r.deleted,
        coverUri: r.coverUri ?? undefined,
    }));
}

export function getDeletedPlaylistIds(): { id: string; updatedAt: number }[] {
    const db = database();
    return db.getAllSync("SELECT id, updatedAt FROM playlists WHERE deleted = 1");
}

export function savePlaylist(p: Playlist, options: { deleted?: boolean } = {}) {
    const db = database();
    db.withTransactionSync(() => {
        db.runSync(
            // An upsert, not INSERT OR REPLACE: the local-only coverUri must survive saves and sync.
            `INSERT INTO playlists (id, name, isSmart, rules, sortBy, sortDir, limitCount, createdAt, updatedAt, deleted)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, isSmart = excluded.isSmart,
                rules = excluded.rules, sortBy = excluded.sortBy, sortDir = excluded.sortDir,
                limitCount = excluded.limitCount, createdAt = excluded.createdAt,
                updatedAt = excluded.updatedAt, deleted = excluded.deleted`,
            p.id,
            p.name,
            p.isSmart ? 1 : 0,
            p.rules ? JSON.stringify(p.rules) : null,
            p.sortBy ?? null,
            p.sortDir ?? null,
            p.limitCount ?? null,
            p.createdAt,
            p.updatedAt,
            options.deleted ? 1 : 0
        );
        db.runSync("DELETE FROM playlist_tracks WHERE playlistId = ?", p.id);
        p.trackIds.forEach((assetId, position) =>
            db.runSync(
                "INSERT OR IGNORE INTO playlist_tracks (playlistId, assetId, position) VALUES (?, ?, ?)",
                p.id,
                assetId,
                position
            )
        );
    });
}

/** Soft delete so the deletion can be synchronised to other devices. */
export function markPlaylistDeleted(id: string) {
    const db = database();
    db.withTransactionSync(() => {
        db.runSync(
            "UPDATE playlists SET deleted = 1, coverUri = NULL, updatedAt = ? WHERE id = ?",
            Date.now(),
            id
        );
        db.runSync("DELETE FROM playlist_tracks WHERE playlistId = ?", id);
    });
}

/**
 * Sets or clears the custom cover. updatedAt stays: the cover is not synchronised, so it must not
 * win "last write wins" against a real edit made on another device.
 */
export function setPlaylistCover(id: string, coverUri: string | null) {
    const db = database();
    db.runSync("UPDATE playlists SET coverUri = ? WHERE id = ?", coverUri, id);
}

// ── Listening history ──────────────────────────────────────────────────────

export function insertListen(assetId: string, startedAt: number, durationMs: number): number {
    const db = database();
    return db.runSync(
        "INSERT INTO listens (assetId, startedAt, durationMs) VALUES (?, ?, ?)",
        assetId,
        startedAt,
        Math.round(durationMs)
    ).lastInsertRowId;
}

export function updateListenDuration(id: number, durationMs: number) {
    database().runSync(
        "UPDATE listens SET durationMs = ? WHERE id = ?",
        Math.round(durationMs),
        id
    );
}

export function getRecentAssetIds(limit = 50): string[] {
    const db = database();
    return db
        .getAllSync<{
            assetId: string;
        }>(
            `SELECT assetId, MAX(startedAt) AS last FROM listens GROUP BY assetId ORDER BY last DESC LIMIT ?`,
            limit
        )
        .map((r) => r.assetId);
}

export type ListenAggregate = { assetId: string; plays: number; totalMs: number };

export function getListenAggregates(since: number): ListenAggregate[] {
    const db = database();
    return db.getAllSync<ListenAggregate>(
        `SELECT assetId, COUNT(*) AS plays, SUM(durationMs) AS totalMs
         FROM listens WHERE startedAt >= ? GROUP BY assetId`,
        since
    );
}

// ── Analysis status (bulk) ─────────────────────────────────────────────────

/**
 * Sets the analysis status of many tracks in one transaction and forgets their job id and error:
 * used when tracks are queued for upload, or when an upload or a job is abandoned.
 */
export function resetAnalysisStatus(assetIds: string[], status: AnalysisStatus) {
    if (assetIds.length === 0) return;
    const db = database();
    db.withTransactionSync(() => {
        for (const chunk of chunks(assetIds)) {
            db.runSync(
                `UPDATE tracks SET analysisStatus = ?, analysisJobId = NULL, analysisError = NULL
                 WHERE assetId IN (${placeholders(chunk.length)})`,
                status,
                ...chunk
            );
        }
    });
}
