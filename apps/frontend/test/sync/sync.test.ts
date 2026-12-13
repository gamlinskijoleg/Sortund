/**
 * Sync between two devices through a fake server that follows apps/backend/src/sync/sync.service.ts:
 * last write wins per key / playlist id, stored times are clamped to the server clock, and the
 * download returns rows whose (client) modification time is later than `since`.
 */
import type { SyncItem, SyncPlaylist } from "../../src/api/endpoints";
import type { MusicTrack, Playlist } from "../../src/data/types";

type Device = { tracks: MusicTrack[]; playlists: Playlist[]; kv: Map<string, string> };
const newDevice = (): Device => ({ tracks: [], playlists: [], kv: new Map() });
const mockDevices: { current: Device } = { current: newDevice() };

jest.mock("../../src/data/db", () => {
    const dev = () => mockDevices.current;
    return {
        getCachedTracks: () => dev().tracks.map((t) => ({ ...t })),
        getPlaylists: (includeDeleted = false) =>
            dev()
                .playlists.filter((p) => includeDeleted || !p.deleted)
                .map((p) => ({ ...p, trackIds: [...p.trackIds] })),
        kvGet: (key: string) => dev().kv.get(key) ?? null,
        kvSet: (key: string, value: string | null) => {
            if (value === null) dev().kv.delete(key);
            else dev().kv.set(key, value);
        },
        runInTransaction: <T>(fn: () => T): T => fn(),
        savePlaylist: (p: Playlist, options: { deleted?: boolean } = {}) => {
            dev().playlists = [
                ...dev().playlists.filter((x) => x.id !== p.id),
                { ...p, trackIds: [...p.trackIds], deleted: !!options.deleted },
            ];
        },
        updateTrack: (assetId: string, changes: Partial<MusicTrack>) => {
            dev().tracks = dev().tracks.map((t) =>
                t.assetId === assetId ? { ...t, ...changes } : t
            );
        },
    };
});

type StoredPlaylist = SyncPlaylist & { deleted: boolean };
const mockServer: {
    now: number;
    items: Map<string, SyncItem>;
    playlists: Map<string, StoredPlaylist>;
    requests: { items: SyncItem[]; playlists: SyncPlaylist[]; since: number }[];
    /** Runs while a request is "on the way" (after it was sent, before the answer arrives). */
    during: (() => void) | null;
} = { now: 0, items: new Map(), playlists: new Map(), requests: [], during: null };

jest.mock("../../src/api/endpoints", () => {
    const sync = (items: SyncItem[], playlists: SyncPlaylist[], since: number) => {
        const s = mockServer;
        s.requests.push({ items, playlists, since });
        const now = s.now;
        const winners = items.filter((i) => {
            const stored = s.items.get(i.key);
            return !stored || i.updatedAt > stored.updatedAt;
        });
        // TypeORM save() of two new rows with one primary key: unique violation -> HTTP 500.
        const fresh = winners.filter((i) => !s.items.has(i.key)).map((i) => i.key);
        if (new Set(fresh).size !== fresh.length) {
            return Promise.reject(new Error("HTTP 500: duplicate key value"));
        }
        for (const i of winners)
            s.items.set(i.key, { ...i, updatedAt: Math.min(i.updatedAt, now) });
        for (const p of playlists) {
            const stored = s.playlists.get(p.id);
            if (!stored || p.updatedAt > stored.updatedAt)
                s.playlists.set(p.id, {
                    ...p,
                    deleted: !!p.deleted,
                    updatedAt: Math.min(p.updatedAt, now),
                });
        }
        const after = since > 0 ? since : -1;
        const response = {
            items: [...s.items.values()].filter((i) => i.updatedAt > after),
            playlists: [...s.playlists.values()].filter((p) => p.updatedAt > after),
            serverTime: now,
            accepted: { items: winners.length, playlists: 0 },
        };
        s.during?.();
        s.during = null;
        return Promise.resolve(structuredClone(response));
    };
    return { syncApi: { sync, download: () => sync([], [], 0) } };
});
jest.mock("../../src/data/music", () => ({ refreshLibrary: jest.fn() }));
jest.mock("../../src/store/usePlaylistStore", () => ({
    usePlaylistStore: { getState: () => ({ load: jest.fn() }) },
}));

// eslint-disable-next-line import/first
import { hasPendingSyncData, resetSyncState, syncNow, useLastSyncStore } from "../../src/sync/sync";

let clock = 0;
let A: Device;
let B: Device;

/** Runs a sync on `device` at time `at` (device and server clocks agree unless skewed). */
async function syncOn(device: Device, at: number, serverSkew = 0) {
    clock = at;
    mockServer.now = at + serverSkew;
    mockDevices.current = device;
    await syncNow();
}

function track(id: string, extra: Partial<MusicTrack> = {}): MusicTrack {
    return {
        assetId: id,
        sourceUri: `file:///${id}.mp3`,
        title: `Title ${id}`,
        artist: "Artist",
        color: "#000",
        duration: 1000,
        addedAt: 0,
        ...extra,
    };
}

function edit(device: Device, assetId: string, at: number, changes: Partial<MusicTrack>) {
    device.tracks = device.tracks.map((t) =>
        t.assetId === assetId ? { ...t, ...changes, userUpdatedAt: at } : t
    );
}

const find = (device: Device, assetId: string) => device.tracks.find((t) => t.assetId === assetId)!;

beforeEach(() => {
    A = newDevice();
    B = newDevice();
    mockServer.items.clear();
    mockServer.playlists.clear();
    mockServer.requests = [];
    mockServer.during = null;
    jest.spyOn(Date, "now").mockImplementation(() => clock);
});
afterEach(() => jest.restoreAllMocks());

describe("sync between devices", () => {
    it("delivers an edit that was uploaded after the other device had synced", async () => {
        A.tracks = [track("x", { fingerprint: "fp-x" })];
        B.tracks = [track("x2", { fingerprint: "fp-x" })];
        await syncOn(A, 1_000);
        await syncOn(B, 1_000);

        edit(B, "x2", 2_000, { isFavourite: true }); // offline, or simply not synced yet
        await syncOn(A, 3_000);
        await syncOn(B, 4_000); // B uploads the edit stamped 2 000
        await syncOn(A, 5_000);

        expect(find(A, "x").isFavourite).toBe(true);
    });

    it("re-uploads a track's data under its fingerprint once the track is analysed", async () => {
        A.tracks = [track("x", { artist: "Art", title: "Song" })];
        edit(A, "x", 2_000, { isFavourite: true });
        await syncOn(A, 3_000); // stored under "meta:art|song"

        // Analysis sets the fingerprint and (from recognition) a different title.
        A.tracks = A.tracks.map((t) => ({ ...t, fingerprint: "fp-x", title: "Song (2011)" }));
        await syncOn(A, 4_000);

        B.tracks = [track("x2", { fingerprint: "fp-x", artist: "Art", title: "Song (2011)" })];
        await syncOn(B, 5_000);
        expect(find(B, "x2").isFavourite).toBe(true);
    });

    it("finds tracks of a playlist made before analysis on a device where they are analysed", async () => {
        A.tracks = [track("x", { artist: "Art", title: "Song" })];
        A.playlists = [
            {
                id: "p1",
                name: "Mix",
                isSmart: false,
                trackIds: ["x"],
                createdAt: 1,
                updatedAt: 2_000,
            },
        ];
        await syncOn(A, 3_000); // the playlist lists "meta:art|song"

        B.tracks = [track("x2", { fingerprint: "fp-x", artist: "Art", title: "Song" })];
        await syncOn(B, 4_000);
        expect(B.playlists[0]!.trackIds).toEqual(["x2"]);
    });

    it("sends one item per key when two local tracks share it", async () => {
        A.tracks = [
            track("i1", { artist: "Unknown Artist", title: "Intro" }),
            track("i2", { artist: "Unknown Artist", title: "Intro" }),
        ];
        edit(A, "i1", 2_000, { isFavourite: true });
        edit(A, "i2", 2_500, { isFavourite: true });
        await syncOn(A, 3_000);
        expect(mockServer.items.get("meta:unknown artist|intro")?.updatedAt).toBe(2_500);
    });

    it("keeps a local edit made while the request was on the way", async () => {
        B.tracks = [track("x2", { fingerprint: "fp-x" })];
        edit(B, "x2", 1_500, { isFavourite: true });
        await syncOn(B, 1_600);

        A.tracks = [track("x", { fingerprint: "fp-x" })];
        mockServer.during = () => edit(A, "x", 1_700, { isFavourite: false, userTags: ["mine"] });
        await syncOn(A, 2_000);

        expect(find(A, "x")).toMatchObject({ userTags: ["mine"], userUpdatedAt: 1_700 });
        await syncOn(A, 3_000);
        expect(mockServer.items.get("fp-x")?.updatedAt).toBe(1_700);
    });

    it("uploads an edit made on a device whose clock is behind the server", async () => {
        A.tracks = [track("x", { fingerprint: "fp-x" })];
        await syncOn(A, 1_000, 9_000);
        edit(A, "x", 2_000, { isFavourite: true });
        await syncOn(A, 2_500, 9_000);
        expect(mockServer.items.get("fp-x")?.data).toMatchObject({ isFavourite: true });
    });
});

describe("sync on one device", () => {
    const playlist = (extra: Partial<Playlist> = {}): Playlist => ({
        id: "p1",
        name: "Mix",
        isSmart: false,
        trackIds: [],
        createdAt: 1,
        updatedAt: 900,
        ...extra,
    });

    it("does not upload anything when the server already has the latest data", async () => {
        A.tracks = [track("x", { fingerprint: "fp-x" })];
        edit(A, "x", 500, { isFavourite: true });
        await syncOn(A, 1_000);
        await syncOn(A, 5_000);
        expect(mockServer.requests.map((r) => r.items.length)).toEqual([0, 1, 0]);
    });

    it("keeps tracks it does not have when a playlist is edited here", async () => {
        mockServer.playlists.set("p1", {
            ...playlist(),
            deleted: false,
            data: { name: "Mix", tracks: ["fp-a", "fp-elsewhere", "fp-b"] },
        });
        A.tracks = [track("a", { fingerprint: "fp-a" }), track("b", { fingerprint: "fp-b" })];
        await syncOn(A, 2_000);
        expect(A.playlists[0]!.trackIds).toEqual(["a", "b"]);

        A.playlists[0] = { ...A.playlists[0]!, trackIds: ["a"], updatedAt: 3_000 }; // remove "b"
        await syncOn(A, 3_500);
        expect(mockServer.playlists.get("p1")!.data.tracks).toEqual(["fp-a", "fp-elsewhere"]);
    });

    it("applies remote data for a track once the track has been scanned", async () => {
        B.tracks = [track("late", { fingerprint: "fp-late" })];
        edit(B, "late", 1_500, { isFavourite: true, title: "Edited", userEdited: ["title"] });
        await syncOn(B, 1_600);

        A.tracks = [];
        await syncOn(A, 2_000); // first sync while the library is still being scanned
        expect(hasPendingSyncData()).toBe(false); // nothing was added since

        A.tracks = [track("late", { fingerprint: "fp-late", addedAt: 2_500 })];
        expect(hasPendingSyncData()).toBe(true);
        await syncOn(A, 3_000);
        expect(find(A, "late")).toMatchObject({
            title: "Edited",
            isFavourite: true,
            userUpdatedAt: 1_500,
        });
        expect(hasPendingSyncData()).toBe(false);
    });

    it("adds a late track to an unchanged playlist without making it a newer edit", async () => {
        mockServer.playlists.set("p1", {
            ...playlist(),
            deleted: false,
            data: { name: "Mix", tracks: ["fp-late", "fp-a"] },
        });
        A.tracks = [track("a", { fingerprint: "fp-a" })];
        await syncOn(A, 2_000);
        A.tracks.push(track("late", { fingerprint: "fp-late", addedAt: 2_500 }));
        await syncOn(A, 3_000);
        expect(A.playlists[0]).toMatchObject({ trackIds: ["late", "a"], updatedAt: 900 });
    });

    it("forgets the account's sync state on sign-out", async () => {
        mockServer.items.set("fp-gone", { key: "fp-gone", data: {}, updatedAt: 1 });
        A.tracks = [track("a", { addedAt: 5_000 })];
        await syncOn(A, 2_000);
        expect(hasPendingSyncData()).toBe(true);
        resetSyncState();
        expect(hasPendingSyncData()).toBe(false);
        expect(A.kv.size).toBe(0);
    });

    it("runs only one sync at a time", async () => {
        mockDevices.current = A;
        await Promise.all([syncNow(), syncNow()]);
        expect(mockServer.requests).toHaveLength(1);
    });

    it("applies only user-editable fields and well-formed values from the server", async () => {
        mockServer.items.set("fp-a", {
            key: "fp-a",
            updatedAt: 1_500,
            data: {
                edits: { title: "Edited", sourceUri: "file:///evil.mp3" },
                userTags: ["ok", 5, { x: 1 }],
                isFavourite: "yes",
            },
        });
        mockServer.playlists.set("p1", {
            ...playlist(),
            deleted: false,
            data: { name: 7, isSmart: true, rules: { match: "all" }, sortBy: "evil", tracks: "x" },
        });
        A.tracks = [track("a", { fingerprint: "fp-a" })];
        await syncOn(A, 2_000);

        expect(find(A, "a")).toMatchObject({
            title: "Edited",
            sourceUri: "file:///a.mp3",
            userEdited: ["title"],
            userTags: ["ok"],
            isFavourite: false,
        });
        expect(A.playlists[0]).toMatchObject({
            name: "Playlist",
            rules: undefined,
            sortBy: undefined,
            trackIds: [],
        });
    });

    it("publishes the time of the last sync so open screens update", async () => {
        resetSyncState();
        expect(useLastSyncStore.getState().at).toBeNull();

        await syncOn(A, 7_000);
        expect(useLastSyncStore.getState().at).toBe(7_000);

        resetSyncState();
        expect(useLastSyncStore.getState().at).toBeNull();
    });

    it("syncs explicitly cleared user-edited fields (3.22)", async () => {
        A.tracks = [
            track("a", {
                fingerprint: "fp-a",
                artist: "",
                album: undefined,
                year: undefined,
                genre: undefined,
                userEdited: ["artist", "album", "year", "genre"],
                userUpdatedAt: 2_000,
            }),
        ];
        B.tracks = [
            track("b", {
                fingerprint: "fp-a",
                artist: "Old Artist",
                album: "Old Album",
                year: 2020,
                date: "2020",
                genre: "rock",
                userUpdatedAt: 1_000,
            }),
        ];

        await syncOn(A, 2_000);
        await syncOn(B, 2_500);

        const synced = find(B, "b");
        expect(synced.artist).toBe("");
        expect(synced.album).toBeUndefined();
        expect(synced.year).toBeUndefined();
        expect(synced.date).toBeUndefined();
        expect(synced.genre).toBeUndefined();
        expect(synced.userEdited).toEqual(
            expect.arrayContaining(["artist", "album", "year", "genre"])
        );
    });
});
