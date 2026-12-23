import { randomUUID } from "crypto";
import { SYNC_OVERLAP_MS, SyncService } from "../src/sync/sync.service";
import { startBackend, type Backend } from "./support/backend";

/** Two-way sync of user data ("last write wins") against PostgreSQL. */
describe("sync (PostgreSQL)", () => {
    let backend: Backend;
    let sync: SyncService;

    beforeAll(async () => {
        backend = await startBackend();
        sync = backend.app.get(SyncService);
    });
    afterAll(() => backend.close());

    const item = (updatedAt: number, isFavourite = true) => ({
        key: "meta:queen|bohemian rhapsody",
        data: { isFavourite },
        updatedAt,
    });
    const upload = (userId: string, items: ReturnType<typeof item>[], since = 0) =>
        sync.sync(userId, { items, playlists: [], since });

    it("keeps the newest change of a track", async () => {
        const user = await backend.newUser();
        await upload(user.id, [item(2000, true)]);

        const older = await upload(user.id, [item(1000, false)]);
        expect(older.accepted.items).toBe(0);
        expect(older.items).toEqual([item(2000, true)]);

        const newer = await upload(user.id, [item(3000, false)]);
        expect(newer.accepted.items).toBe(1);
        expect(newer.items).toEqual([item(3000, false)]);
    });

    it("clamps a timestamp from the future to the server time", async () => {
        const user = await backend.newUser();
        const future = Date.now() + 365 * 24 * 60 * 60_000;

        const result = await upload(user.id, [item(future)]);

        // Otherwise a device with a wrong clock would win every later edit.
        expect(result.items[0]!.updatedAt).toBeLessThanOrEqual(result.serverTime);
    });

    it("returns what reached the server after `since`, also an edit made earlier offline", async () => {
        const user = await backend.newUser();
        const lastDownload = await upload(user.id, []);

        // Another device uploads an edit it made long before this device's last download.
        await upload(user.id, [item(lastDownload.serverTime - 3_600_000)]);

        expect((await upload(user.id, [], lastDownload.serverTime)).items).toHaveLength(1);
    });

    it("does not return changes that reached the server before `since`", async () => {
        const user = await backend.newUser();
        await upload(user.id, [item(1000)]);
        const later = Date.now() + SYNC_OVERLAP_MS + 1000;

        expect((await upload(user.id, [], later)).items).toEqual([]);
    });

    it("keeps every user's data apart", async () => {
        const [owner, other] = [await backend.newUser(), await backend.newUser()];
        await upload(owner.id, [item(1000)]);

        expect((await upload(other.id, [])).items).toEqual([]);
    });

    it("never overwrites another user's playlist that shares an id", async () => {
        const [owner, intruder] = [await backend.newUser(), await backend.newUser()];
        const id = randomUUID();
        const playlist = (name: string, updatedAt: number) => ({
            id,
            data: { name },
            updatedAt,
        });
        await sync.sync(owner.id, { items: [], playlists: [playlist("Mine", 1000)], since: 0 });

        const attempt = await sync.sync(intruder.id, {
            items: [],
            playlists: [playlist("Taken", 2000)],
            since: 0,
        });

        expect(attempt.accepted.playlists).toBe(0);
        const ownerView = await sync.sync(owner.id, { items: [], playlists: [], since: 0 });
        expect(ownerView.playlists).toEqual([
            { id, data: { name: "Mine" }, deleted: false, updatedAt: 1000 },
        ]);
    });

    it("keeps a deleted playlist as a tombstone, so other devices delete it too", async () => {
        const user = await backend.newUser();
        const id = randomUUID();
        await sync.sync(user.id, {
            items: [],
            playlists: [{ id, data: { name: "Old" }, updatedAt: 1000 }],
            since: 0,
        });

        const result = await sync.sync(user.id, {
            items: [],
            playlists: [{ id, data: {}, deleted: true, updatedAt: 2000 }],
            since: 0,
        });

        expect(result.playlists).toEqual([{ id, data: {}, deleted: true, updatedAt: 2000 }]);
    });
});
