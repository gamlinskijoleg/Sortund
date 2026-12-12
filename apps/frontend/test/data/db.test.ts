import type { MusicTrack } from "../../src/data/types";

jest.mock("expo-sqlite", () => jest.requireActual<object>("./fake-sqlite"));
jest.mock("@/utils/logger", () => ({
    log: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

type Db = typeof import("../../src/data/db");
type Fake = typeof import("./fake-sqlite");

/** Schema of the first app version (user_version 0). */
const V1_SCHEMA = `CREATE TABLE tracks (
    assetId TEXT PRIMARY KEY NOT NULL,
    sourceUri TEXT NOT NULL,
    title TEXT, artist TEXT, album TEXT, artwork TEXT, duration REAL,
    genre TEXT, date TEXT, rating TEXT, analysis_source TEXT, tags TEXT,
    isAnalyzed INTEGER DEFAULT 0, color TEXT NOT NULL, modificationTime INTEGER DEFAULT 0
)`;

/** A fresh in-memory database; `seed` runs before the schema is created or migrated. */
function load(seed?: (fake: Fake) => void): { db: Db; fake: Fake } {
    jest.resetModules();
    const db = jest.requireActual<Db>("../../src/data/db");
    const fake = jest.requireMock<Fake>("expo-sqlite");
    seed?.(fake);
    db.initDatabase();
    return { db, fake };
}

function scanned(over: Partial<MusicTrack> & { assetId: string }): MusicTrack {
    return {
        sourceUri: `file:///storage/emulated/0/Music/${over.assetId}.mp3`,
        filename: `${over.assetId}.mp3`,
        title: "Title",
        artist: "Artist",
        color: "c",
        duration: 1000,
        modificationTime: 1,
        ...over,
    };
}

describe("schema upgrades", () => {
    it("upgrades a database created by the first version and keeps its tracks", () => {
        const { db } = load(({ rawDb }) => {
            rawDb().exec(V1_SCHEMA);
            rawDb().exec(
                `INSERT INTO tracks (assetId, sourceUri, title, artist, color, isAnalyzed)
                 VALUES ('1', 'file:///a.mp3', 'Song', 'Queen', 'c', 1)`
            );
        });

        const [track] = db.getCachedTracks();
        expect(track).toMatchObject({
            assetId: "1",
            title: "Song",
            artist: "Queen",
            analysisStatus: "done",
            isFavourite: false,
        });
        expect(track!.addedAt).toEqual(expect.any(Number));
    });

    it("drops the English placeholder stored for tracks without an artist", () => {
        const { db } = load(({ rawDb }) => {
            rawDb().exec(V1_SCHEMA);
            rawDb().exec(
                `INSERT INTO tracks (assetId, sourceUri, title, artist, color) VALUES
                 ('1', 'file:///a.mp3', 'A', 'Unknown Artist', 'c'),
                 ('2', 'file:///b.mp3', 'B', 'Queen', 'c')`
            );
        });

        const artists = Object.fromEntries(db.getCachedTracks().map((t) => [t.assetId, t.artist]));
        expect(artists).toEqual({ "1": "", "2": "Queen" });
    });
});

describe("scanned tracks", () => {
    it("a rescan refreshes file data but keeps edits, favourites, the added date and artwork", async () => {
        const { db } = load();
        await db.upsertScannedTracksAsync([
            scanned({ assetId: "1", title: "Old", artwork: "file:///art/1.jpg", addedAt: 5 }),
        ]);
        db.updateTrack("1", { title: "Mine", userEdited: ["title"], isFavourite: true });

        await db.upsertScannedTracksAsync([
            scanned({
                assetId: "1",
                title: "From tags",
                artist: "New artist",
                artwork: "file:///art/other.jpg",
                modificationTime: 9,
                addedAt: 99,
            }),
        ]);

        expect(db.getTrack("1")).toMatchObject({
            title: "Mine",
            artist: "New artist",
            isFavourite: true,
            addedAt: 5,
            artwork: "file:///art/1.jpg",
            modificationTime: 9,
        });
    });

    it("stores a missing artist as empty", async () => {
        const { db } = load();
        await db.upsertScannedTracksAsync([scanned({ assetId: "1", artist: "" })]);
        expect(db.getTrack("1")!.artist).toBe("");
    });
});

describe("updateTrack", () => {
    it("writes known columns and ignores keys that are not columns (e.g. from a synced payload)", async () => {
        const { db } = load();
        await db.upsertScannedTracksAsync([scanned({ assetId: "1" })]);

        // Not an object literal at the call, so the extra keys reach updateTrack as they would at runtime.
        const payload = {
            title: "New",
            isFavourite: true,
            unknownField: "x",
            "title = 'pwned', artist": "y",
        };
        db.updateTrack("1", payload);

        expect(db.getTrack("1")).toMatchObject({
            title: "New",
            artist: "Artist",
            isFavourite: true,
        });
    });

    it("recomputes the effective tags from the stored AI tags when the user's tags change", async () => {
        const { db } = load();
        await db.upsertScannedTracksAsync([scanned({ assetId: "1" })]);
        db.updateTrack("1", {
            tagDetails: [
                { label: "rock", category: "genre", confidence: 0.9 },
                { label: "piano", category: "instrument", confidence: 0.4 },
            ],
        });
        expect(db.getTrack("1")!.tags).toEqual(["rock", "piano"]);

        db.updateTrack("1", { userTags: ["road trip"], removedTags: ["Piano"] });

        expect(db.getTrack("1")!.tags).toEqual(["rock", "road trip"]);
    });

    it("writes changes that do not affect tags with a single statement", async () => {
        const { db, fake } = load();
        await db.upsertScannedTracksAsync([scanned({ assetId: "1" })]);
        const before = fake.statements.length;

        db.updateTrack("1", { isFavourite: true, userUpdatedAt: 5 });

        expect(fake.statements.slice(before)).toEqual([
            "UPDATE tracks SET isFavourite = ?, userUpdatedAt = ? WHERE assetId = ?",
        ]);
    });
});

describe("lyrics", () => {
    it("are left out of list queries and loaded on demand", async () => {
        const { db } = load();
        await db.upsertScannedTracksAsync([scanned({ assetId: "1" })]);
        db.updateTrack("1", { lyrics: "la la la", lyricsSource: "lrclib" });

        const [listed] = db.getCachedTracks();
        expect(listed).not.toHaveProperty("lyrics");
        expect(listed!.lyricsSource).toBe("lrclib");
        expect(db.getLyrics(listed!)).toBe("la la la");
        expect(db.getLyrics({ assetId: "missing" })).toBeUndefined();
    });
});

describe("playlist covers", () => {
    const base = { name: "P", isSmart: false, trackIds: [], createdAt: 1, updatedAt: 1 };

    it("keeps the custom cover when the playlist is saved again (e.g. by sync)", () => {
        const { db } = load();
        db.savePlaylist({ id: "p", ...base });
        db.setPlaylistCover("p", "file:///covers/p_1.jpg");

        db.savePlaylist({ id: "p", ...base, name: "Renamed", updatedAt: 2 });

        expect(db.getPlaylists()[0]).toMatchObject({
            name: "Renamed",
            updatedAt: 2,
            coverUri: "file:///covers/p_1.jpg",
        });
    });

    it("does not touch updatedAt, and clears the cover with the playlist", () => {
        const { db } = load();
        db.savePlaylist({ id: "p", ...base });
        db.setPlaylistCover("p", "file:///covers/p_1.jpg");
        expect(db.getPlaylists()[0]!.updatedAt).toBe(1);

        db.setPlaylistCover("p", null);
        expect(db.getPlaylists()[0]!.coverUri).toBeUndefined();

        db.setPlaylistCover("p", "file:///covers/p_2.jpg");
        db.markPlaylistDeleted("p");
        expect(db.getPlaylists(true)[0]!.coverUri).toBeUndefined();
    });
});

describe("batched writes", () => {
    it("deletes tracks together with their playlist entries", async () => {
        const { db } = load();
        await db.upsertScannedTracksAsync(["1", "2", "3"].map((id) => scanned({ assetId: id })));
        db.savePlaylist({
            id: "p",
            name: "P",
            isSmart: false,
            trackIds: ["1", "2", "3"],
            createdAt: 1,
            updatedAt: 1,
        });

        await db.deleteTracksByIdAsync(["1", "3"]);

        expect(db.getCachedTracks().map((t) => t.assetId)).toEqual(["2"]);
        expect(db.getPlaylists()[0]!.trackIds).toEqual(["2"]);
    });

    it("deletes thousands of tracks with a few statements", async () => {
        const { db, fake } = load();
        const ids = Array.from({ length: 1200 }, (_, i) => String(i));
        await db.upsertScannedTracksAsync(ids.map((id) => scanned({ assetId: id })));
        const before = fake.statements.length;

        await db.deleteTracksByIdAsync(ids);

        expect(db.getCachedTracks()).toHaveLength(0);
        expect(fake.statements.length - before).toBeLessThanOrEqual(10);
    });

    it("stores file signatures", async () => {
        const { db } = load();
        await db.upsertScannedTracksAsync(["1", "2"].map((id) => scanned({ assetId: id })));

        await db.setContentHashesAsync(new Map([["2", "mp3:abc"]]));

        expect(db.getCachedTracks().map((t) => t.contentHash ?? null)).toEqual([null, "mp3:abc"]);
    });

    it("loads selected tracks by id", async () => {
        const { db } = load();
        await db.upsertScannedTracksAsync(["1", "2", "3"].map((id) => scanned({ assetId: id })));

        const ids = db
            .getTracksById(["3", "1", "missing"])
            .map((t) => t.assetId)
            .sort();

        expect(ids).toEqual(["1", "3"]);
        expect(db.getTracksById([])).toEqual([]);
    });
});

describe("relocateArtwork", () => {
    it("re-points moved artwork, re-reads tracks whose file is gone and retries failures", async () => {
        const { db } = load();
        const cache = "file:///data/app/cache/";
        await db.upsertScannedTracksAsync([
            scanned({ assetId: "moved", artwork: `${cache}artwork/cover_moved.png` }),
            scanned({ assetId: "lost", artwork: `${cache}artwork/cover_lost.png` }),
            scanned({ assetId: "failed", artwork: `${cache}artwork/cover_failed.png` }),
            scanned({ assetId: "kept", artwork: "file:///data/app/files/artwork/cover_kept.jpg" }),
            scanned({ assetId: "none" }),
        ]);
        const relocate = jest.fn((uri: string) => {
            if (uri.includes("moved")) return "file:///data/app/files/artwork/cover_moved.png";
            if (uri.includes("failed")) throw new Error("disk full");
            return null;
        });

        db.relocateArtwork(cache, relocate);

        expect(relocate).toHaveBeenCalledTimes(3);
        const byId = Object.fromEntries(db.getCachedTracks().map((t) => [t.assetId, t]));
        expect(byId.moved).toMatchObject({
            artwork: "file:///data/app/files/artwork/cover_moved.png",
            modificationTime: 1,
        });
        expect(byId.lost!.artwork).toBeUndefined();
        expect(byId.lost!.modificationTime).toBe(0);
        expect(byId.failed!.artwork).toBe(`${cache}artwork/cover_failed.png`);
        expect(byId.kept!.artwork).toBe("file:///data/app/files/artwork/cover_kept.jpg");
    });
});
