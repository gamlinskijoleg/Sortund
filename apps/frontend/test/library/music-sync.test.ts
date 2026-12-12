/* eslint-disable @typescript-eslint/require-await -- mocks emulate async native APIs */
import type { MusicTrack } from "../../src/data/types";

// ── expo-media-library mock: albums hold assets; inspection/queries can be made to fail ───────────

type FakeAsset = { id: string; uri: string; filename: string; modificationTime: number };
type FakeAlbum = {
    id: string;
    assets: FakeAsset[];
    failInspection?: boolean;
    failListing?: boolean;
};

const mockMedia: { albums: FakeAlbum[]; nativeCalls: number } = { albums: [], nativeCalls: 0 };

function mockAssetById(assetId: string): FakeAsset {
    for (const album of mockMedia.albums) {
        const found = album.assets.find((a) => a.id === assetId);
        if (found) return found;
    }
    throw new Error(`unknown asset ${assetId}`);
}

jest.mock("expo-media-library", () => {
    class Asset {
        id: string;
        constructor(id: string) {
            this.id = id;
        }
        async getUri() {
            mockMedia.nativeCalls += 1;
            return mockAssetById(this.id).uri;
        }
        async getFilename() {
            mockMedia.nativeCalls += 1;
            return mockAssetById(this.id).filename;
        }
        async getModificationTime() {
            mockMedia.nativeCalls += 1;
            return mockAssetById(this.id).modificationTime;
        }
    }
    class Query {
        private target: FakeAlbum | null = null;
        private max = Infinity;
        album(album: FakeAlbum) {
            this.target = album;
            return this;
        }
        eq() {
            return this;
        }
        limit(n: number) {
            this.max = n;
            return this;
        }
        private rows() {
            const album = this.target!;
            // An inspection query is the only one with limit(1).
            if (this.max === 1 && album.failInspection) throw new Error("transient failure");
            if (this.max !== 1 && album.failListing) throw new Error("transient failure");
            return album.assets.slice(0, this.max);
        }
        async exe() {
            mockMedia.nativeCalls += 1;
            return this.rows().map((a) => new Asset(a.id));
        }
        async exeForMetadata() {
            mockMedia.nativeCalls += 1;
            return this.rows().map((a) => ({
                id: a.id,
                filename: a.filename,
                modificationTime: a.modificationTime,
            }));
        }
    }
    return {
        Album: { getAll: jest.fn(async () => mockMedia.albums) },
        Asset,
        Query,
        AssetField: { MEDIA_TYPE: "mediaType" },
        MediaType: { AUDIO: "audio" },
        requestPermissionsAsync: jest.fn(async () => ({ granted: true })),
    };
});

jest.mock("react-native-audio-metadata", () => ({
    getMetadata: jest.fn(async () => ({ title: "T", artist: "A", duration: 100 })),
    getArtwork: jest.fn(async () => null),
}));

const mockDb = {
    deleteTracksByIdAsync: jest.fn(async (_ids: string[]) => undefined),
    upsertScannedTracksAsync: jest.fn(async (_tracks: MusicTrack[]) => undefined),
    setContentHashesAsync: jest.fn(async () => undefined),
    relocateArtwork: jest.fn((_prefix: string, _relocate: unknown): void => undefined),
    getCachedTracks: jest.fn((): MusicTrack[] => []),
};
jest.mock("../../src/data/db", () => ({
    getCachedTracks: () => mockDb.getCachedTracks(),
    getTracksById: jest.fn(() => []),
    initDatabase: jest.fn(),
    upsertScannedTracksAsync: (tracks: MusicTrack[]) => mockDb.upsertScannedTracksAsync(tracks),
    deleteTracksByIdAsync: (ids: string[]) => mockDb.deleteTracksByIdAsync(ids),
    setContentHashesAsync: () => mockDb.setContentHashesAsync(),
    relocateArtwork: (prefix: string, relocate: unknown) =>
        mockDb.relocateArtwork(prefix, relocate),
}));
jest.mock("../../src/data/file-signature", () => ({ computeContentHash: () => "hash" }));
jest.mock("../../src/store/usePlayerStore", () => ({
    usePlayerStore: { getState: jest.fn() },
}));
jest.mock("@/utils/file-utils", () => ({
    saveArtworkFromBase64: jest.fn(() => null),
    cacheDirectoryUri: () => "file:///data/app/cache/",
    moveToArtworkDirectory: jest.fn(),
}));
jest.mock("@/utils/logger", () => ({
    log: { debug: jest.fn(), warn: jest.fn(), error: jest.fn(), info: jest.fn() },
}));

// eslint-disable-next-line import/first
import { startLibrarySync, syncMusicLibrary } from "../../src/data/music";
// eslint-disable-next-line import/first
import { moveToArtworkDirectory } from "@/utils/file-utils";

const mockAudioMetadata = jest.requireMock<{
    getMetadata: jest.Mock<Promise<Record<string, unknown>>, [string]>;
}>("react-native-audio-metadata");

function makeAlbum(id: string, count: number, failInspection = false): FakeAlbum {
    return {
        id,
        failInspection,
        assets: Array.from({ length: count }, (_, i) => ({
            id: `content://media/external/audio/media/${id}${i}`,
            uri: `file:///storage/emulated/0/Music/${id}/${i}.mp3`,
            filename: `${i}.mp3`,
            modificationTime: 1000,
        })),
    };
}

function cachedFrom(albums: FakeAlbum[]): MusicTrack[] {
    return albums.flatMap((album) =>
        album.assets.map((a) => ({
            assetId: a.id.split("/").pop()!,
            sourceUri: a.uri,
            filename: a.filename,
            title: a.filename,
            artist: "A",
            color: "x",
            duration: 1,
            modificationTime: a.modificationTime,
            contentHash: "hash",
        }))
    );
}

beforeEach(() => {
    jest.clearAllMocks();
    mockMedia.nativeCalls = 0;
});

describe("syncMusicLibrary", () => {
    it("deletes cached tracks whose files are gone", async () => {
        const rock = makeAlbum("rock", 10);
        const pop = makeAlbum("pop", 10);
        const cached = cachedFrom([rock, pop]);
        rock.assets.splice(0, 2);
        mockMedia.albums = [rock, pop];

        await syncMusicLibrary(cached, () => {});

        expect(mockDb.deleteTracksByIdAsync).toHaveBeenCalledWith(["rock0", "rock1"]);
    });

    it("keeps the tracks of an album that could not be inspected (incomplete scan)", async () => {
        const rock = makeAlbum("rock", 10);
        const pop = makeAlbum("pop", 10, true);
        mockMedia.albums = [rock, pop];

        await syncMusicLibrary(cachedFrom([rock, pop]), () => {});

        expect(mockDb.deleteTracksByIdAsync).not.toHaveBeenCalled();
    });

    it("keeps the tracks of an album whose files could not be listed", async () => {
        const rock = makeAlbum("rock", 10);
        const pop = makeAlbum("pop", 10);
        pop.failListing = true;
        mockMedia.albums = [rock, pop];

        await syncMusicLibrary(cachedFrom([rock, pop]), () => {});

        expect(mockDb.deleteTracksByIdAsync).not.toHaveBeenCalled();
    });

    it("does not wipe most of the library at once (e.g. a missing SD card)", async () => {
        const internal = makeAlbum("internal", 5);
        const sdCard = makeAlbum("sd", 40);
        const cached = cachedFrom([internal, sdCard]);
        mockMedia.albums = [internal]; // the SD card volume is not mounted

        await syncMusicLibrary(cached, () => {});

        expect(mockDb.deleteTracksByIdAsync).not.toHaveBeenCalled();
    });

    it("allows a large deletion when explicitly requested (full rescan)", async () => {
        const internal = makeAlbum("internal", 5);
        const sdCard = makeAlbum("sd", 40);
        const cached = cachedFrom([internal, sdCard]);
        mockMedia.albums = [internal];

        await syncMusicLibrary(cached, () => {}, { allowMassDeletion: true });

        expect(mockDb.deleteTracksByIdAsync).toHaveBeenCalledTimes(1);
        expect(mockDb.deleteTracksByIdAsync.mock.calls[0]![0]).toHaveLength(40);
    });

    it("reports how many of the files to read are done", async () => {
        const rock = makeAlbum("rock", 25);
        mockMedia.albums = [rock];
        const progress: [number, number][] = [];

        await syncMusicLibrary([], () => {}, {
            onFileProgress: (done, total) => progress.push([done, total]),
        });

        expect(progress).toEqual([
            [0, 25],
            [10, 25],
            [20, 25],
            [25, 25],
        ]);
    });

    it("reads modification times in bulk instead of one native call per file", async () => {
        const rock = makeAlbum("rock", 200);
        mockMedia.albums = [rock];

        await syncMusicLibrary(cachedFrom([rock]), () => {});

        // Unchanged library: album inspection (query + getUri) and one bulk query only.
        expect(mockMedia.nativeCalls).toBeLessThan(10);
        expect(mockDb.upsertScannedTracksAsync).not.toHaveBeenCalled();
    });

    it("re-reads new and modified files", async () => {
        const rock = makeAlbum("rock", 3);
        const cached = cachedFrom([rock]);
        rock.assets[1]!.modificationTime = 5000;
        rock.assets.push({
            id: "content://media/external/audio/media/new",
            uri: "file:///storage/emulated/0/Music/rock/new.mp3",
            filename: "new.mp3",
            modificationTime: 1,
        });
        mockMedia.albums = [rock];

        await syncMusicLibrary(cached, () => {});

        const upserted = mockDb.upsertScannedTracksAsync.mock.calls.flatMap((c) => c[0]);
        expect(upserted.map((t) => t.assetId).sort()).toEqual(["new", "rock1"]);
        expect(upserted.find((t) => t.assetId === "rock1")!.modificationTime).toBe(5000);
        expect(upserted.find((t) => t.assetId === "new")!.filename).toBe("new.mp3");
    });

    it("stores tag values, the file name as a fallback title and no placeholder artist", async () => {
        const rock = makeAlbum("rock", 2);
        mockMedia.albums = [rock];
        mockAudioMetadata.getMetadata
            .mockResolvedValueOnce({ title: " Song ", artist: " Queen ", duration: 215_000 })
            .mockResolvedValueOnce({});

        await syncMusicLibrary([], () => {});

        const upserted = mockDb.upsertScannedTracksAsync.mock.calls.flatMap((c) => c[0]);
        expect(upserted.map(({ title, artist }) => ({ title, artist }))).toEqual([
            { title: "Song", artist: "Queen" },
            { title: "1", artist: "" },
        ]);
    });

    it("keeps the duration reported in milliseconds, even for very short files", async () => {
        mockMedia.albums = [makeAlbum("rock", 1)];
        mockAudioMetadata.getMetadata.mockResolvedValueOnce({ title: "Beep", duration: 600 });

        await syncMusicLibrary([], () => {});

        expect(mockDb.upsertScannedTracksAsync.mock.calls[0]![0][0]!.duration).toBe(600);
    });

    it("does not touch files of unsupported formats on every scan", async () => {
        const rock = makeAlbum("rock", 1);
        rock.assets.push({
            id: "content://media/external/audio/media/voice",
            uri: "file:///storage/emulated/0/Music/rock/voice.amr",
            filename: "voice.amr",
            modificationTime: 1000,
        });
        mockMedia.albums = [rock];

        await syncMusicLibrary(cachedFrom([makeAlbum("rock", 1)]), () => {});

        // Album inspection (query + getUri) and one bulk listing; the .amr file is never opened.
        expect(mockMedia.nativeCalls).toBe(3);
        expect(mockDb.upsertScannedTracksAsync).not.toHaveBeenCalled();
    });
});

describe("startLibrarySync", () => {
    const store = {
        hasSynced: false,
        setHasSynced: jest.fn(),
        setLibraryTracks: jest.fn(),
        setLibraryLoading: jest.fn(),
    };

    beforeEach(() => {
        jest.useFakeTimers(); // the background scan is not part of these tests
        jest.mocked(
            jest.requireMock<{ usePlayerStore: { getState: jest.Mock } }>(
                "../../src/store/usePlayerStore"
            ).usePlayerStore.getState
        ).mockReturnValue(store);
    });
    afterEach(() => jest.useRealTimers());

    it("moves artwork out of the cache before the library is loaded", () => {
        const cached = cachedFrom([makeAlbum("rock", 1)]);
        mockDb.getCachedTracks.mockReturnValue(cached);

        void startLibrarySync(true);

        expect(mockDb.relocateArtwork).toHaveBeenCalledWith(
            "file:///data/app/cache/",
            moveToArtworkDirectory
        );
        expect(mockDb.relocateArtwork.mock.invocationCallOrder[0]!).toBeLessThan(
            mockDb.getCachedTracks.mock.invocationCallOrder[0]!
        );
        expect(store.setLibraryTracks).toHaveBeenCalledWith(cached);
    });

    it("still loads the library when the artwork cannot be moved", () => {
        mockDb.relocateArtwork.mockImplementationOnce(() => {
            throw new Error("disk I/O error");
        });

        void startLibrarySync(true);

        expect(store.setLibraryTracks).toHaveBeenCalled();
    });
});
