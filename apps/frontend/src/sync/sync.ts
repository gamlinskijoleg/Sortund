import { create } from "zustand";
import { syncApi, type SyncItem, type SyncPlaylist } from "../api/endpoints";
import { getCachedTracks, getPlaylists, kvGet, kvSet, savePlaylist, updateTrack } from "../data/db";
import { refreshLibrary } from "../data/music";
import {
    SORT_DIRS,
    SORT_KEYS,
    type EditableField,
    type MusicTrack,
    type Playlist,
    type TrackChanges,
} from "../data/types";
import { smartRulesSchema } from "../data/schemas";
import { syncKey } from "../library/track-utils";
import { isOneOf, isRecord, typedKeys } from "../utils/guards";
import { mergePlaylistKeys } from "./merge";
import { usePlaylistStore } from "../store/usePlaylistStore";

const LAST_KEY = "sync.lastAt";
/** Set when the last sync got remote data for tracks that were not on this device. */
const UNMATCHED_KEY = "sync.unmatched";
/** Download cursor of earlier versions (see runSync for why it is gone). */
const LEGACY_SINCE_KEY = "sync.since";
/** The server accepts at most 20 000 items and 2 000 playlists per request. */
const ITEMS_PER_REQUEST = 5000;
const PLAYLISTS_PER_REQUEST = 500;

type SyncResponse = Awaited<ReturnType<typeof syncApi.sync>>;

/** User-owned data of a track; analysis results are not synced (they come from the server cache). */
type ItemData = {
    edits?: Partial<Record<EditableField, string | number>>;
    userTags?: string[];
    removedTags?: string[];
    isFavourite?: boolean;
};

export function buildItem(track: MusicTrack): SyncItem | null {
    const hasUserData =
        (track.userEdited?.length ?? 0) > 0 ||
        (track.userTags?.length ?? 0) > 0 ||
        (track.removedTags?.length ?? 0) > 0 ||
        !!track.isFavourite ||
        !!track.userUpdatedAt;
    if (!hasUserData) return null;

    const edits: ItemData["edits"] = {};
    for (const field of track.userEdited ?? []) {
        const value = track[field];
        if (value !== undefined && value !== null && value !== "") edits[field] = value;
    }
    const data: ItemData = {
        edits,
        userTags: track.userTags ?? [],
        removedTags: track.removedTags ?? [],
        isFavourite: !!track.isFavourite,
    };
    return { key: syncKey(track), data, updatedAt: track.userUpdatedAt || 1 };
}

/** Editable fields that hold text; `year` is the only numeric one. */
const TEXT_FIELDS = ["title", "artist", "album", "genre", "mood"] as const;

const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

export function applyItem(track: MusicTrack, item: SyncItem) {
    const data = item.data;
    // Server data is not trusted to name columns: only user-editable fields of the right type are applied.
    const remote = isRecord(data.edits) ? data.edits : {};
    const edits: Pick<TrackChanges, EditableField> = {};
    for (const field of TEXT_FIELDS) {
        const value = remote[field];
        if (typeof value === "string") edits[field] = value;
    }
    if (typeof remote.year === "number") edits.year = remote.year;
    const fields = typedKeys(edits);
    updateTrack(track.assetId, {
        ...edits,
        ...(edits.year ? { date: String(edits.year) } : {}),
        userEdited: [...new Set([...(track.userEdited ?? []), ...fields])],
        userTags: strings(data.userTags),
        removedTags: strings(data.removedTags),
        isFavourite: data.isFavourite === true,
        userUpdatedAt: item.updatedAt,
    });
}

/** Fields of a remote playlist; malformed values are dropped (server data is not trusted). */
function readPlaylist(data: Record<string, unknown>) {
    const rules = smartRulesSchema.safeParse(data.rules);
    const { sortBy, sortDir, limitCount, name } = data;
    return {
        name: typeof name === "string" && name.trim() ? name : "Playlist",
        isSmart: data.isSmart === true,
        rules: rules.success ? rules.data : undefined,
        sortBy: isOneOf(SORT_KEYS, sortBy) ? sortBy : undefined,
        sortDir: isOneOf(SORT_DIRS, sortDir) ? sortDir : undefined,
        limitCount: typeof limitCount === "number" && limitCount > 0 ? limitCount : undefined,
        tracks: strings(data.tracks),
    };
}

/**
 * Local tracks by every key remote data may use for them: the sync key, and for analysed tracks
 * also the artist/title key under which their data was saved before the analysis.
 */
function indexTracks(tracks: MusicTrack[]): Map<string, MusicTrack[]> {
    const byKey = new Map<string, MusicTrack[]>();
    const add = (key: string, track: MusicTrack) => {
        const list = byKey.get(key);
        if (list) list.push(track);
        else byKey.set(key, [track]);
    };
    for (const t of tracks) {
        add(syncKey(t), t);
        if (t.fingerprint) add(syncKey({ artist: t.artist, title: t.title }), t);
    }
    return byKey;
}

/** Applies remote data newer than the local copy ("last write wins", REQ 60). */
function applyRemote(remote: SyncResponse) {
    const tracks = getCachedTracks();
    const byKey = indexTracks(tracks);
    let unmatched = false;

    // A track can match two remote items (fingerprint and artist/title key): the newest one wins.
    const newest = new Map<string, { track: MusicTrack; item: SyncItem }>();
    for (const item of remote.items) {
        const local = byKey.get(item.key);
        if (!local) unmatched = true;
        for (const track of local ?? []) {
            const best = newest.get(track.assetId)?.item.updatedAt ?? track.userUpdatedAt ?? 0;
            if (item.updatedAt > best) newest.set(track.assetId, { track, item });
        }
    }
    for (const { track, item } of newest.values()) applyItem(track, item);

    const localById = new Map(getPlaylists(true).map((p) => [p.id, p]));
    let playlists = 0;
    for (const remotePlaylist of remote.playlists) {
        const data = readPlaylist(remotePlaylist.data);
        const local = localById.get(remotePlaylist.id);
        if (!remotePlaylist.deleted && data.tracks.some((k) => !byKey.has(k))) unmatched = true;

        if (!local || remotePlaylist.updatedAt > local.updatedAt) {
            const trackIds = data.tracks.flatMap((k) => byKey.get(k)?.[0]?.assetId ?? []);
            const { tracks: _keys, ...fields } = data;
            savePlaylist(
                {
                    id: remotePlaylist.id,
                    ...fields,
                    trackIds: remotePlaylist.deleted ? [] : [...new Set(trackIds)],
                    createdAt: local?.createdAt ?? remotePlaylist.updatedAt,
                    updatedAt: remotePlaylist.updatedAt,
                },
                { deleted: remotePlaylist.deleted }
            );
            playlists++;
        } else if (
            remotePlaylist.updatedAt === local.updatedAt &&
            !local.deleted &&
            !remotePlaylist.deleted
        ) {
            addLateTracks(local, data.tracks, byKey);
        }
    }
    return { items: newest.size, playlists, unmatched };
}

/**
 * A playlist unchanged on both sides since the last sync gets the tracks that were scanned (or
 * analysed) on this device since then, at their remote position. Not a user edit: the timestamp
 * stays, so this never wins "last write wins" against another device.
 */
function addLateTracks(local: Playlist, keys: string[], byKey: Map<string, MusicTrack[]>) {
    const ids = new Set(local.trackIds);
    // Per remote entry: the playlist's own track answering to the key, else the first local match.
    const order = keys.flatMap((k) => {
        const matches = byKey.get(k) ?? [];
        return (matches.find((t) => ids.has(t.assetId)) ?? matches[0])?.assetId ?? [];
    });
    const added = order.filter((id) => !ids.has(id));
    if (added.length === 0) return;
    savePlaylist({ ...local, trackIds: mergePlaylistKeys(local.trackIds, order, new Set(added)) });
}

/** What is newer on this device than on the server (or missing there). */
function localChanges(remote: SyncResponse) {
    const tracks = getCachedTracks();
    const byKey = indexTracks(tracks);

    const remoteItems = new Map(remote.items.map((i) => [i.key, i.updatedAt]));
    // One item per key: copies of a file (or tracks with the same artist/title) share it.
    const localItems = new Map<string, SyncItem>();
    for (const t of tracks) {
        const item = buildItem(t);
        const other = item && localItems.get(item.key);
        if (item && (!other || item.updatedAt > other.updatedAt)) localItems.set(item.key, item);
    }
    const items = [...localItems.values()].filter(
        (i) => i.updatedAt > (remoteItems.get(i.key) ?? -1)
    );

    const remotePlaylists = new Map(remote.playlists.map((p) => [p.id, p]));
    const trackById = new Map(tracks.map((t) => [t.assetId, t]));
    const playlists = getPlaylists(true)
        .filter((p) => p.updatedAt > (remotePlaylists.get(p.id)?.updatedAt ?? -1))
        .map((p): SyncPlaylist => {
            const stored = remotePlaylists.get(p.id);
            const remoteKeys = stored && !stored.deleted ? readPlaylist(stored.data).tracks : [];
            // A track keeps the key the server copy already uses for it, so devices that know it
            // only by that key (e.g. not analysed there) still find it.
            const keyOf = (t: MusicTrack) =>
                remoteKeys.find((k) => byKey.get(k)?.includes(t)) ?? syncKey(t);
            const localKeys = [
                ...new Set(
                    p.trackIds.flatMap((id) =>
                        trackById.has(id) ? [keyOf(trackById.get(id)!)] : []
                    )
                ),
            ];
            // Tracks this device does not have stay in the playlist for the devices that have them.
            const absent = new Set(remoteKeys.filter((k) => !byKey.has(k)));
            return {
                id: p.id,
                deleted: !!p.deleted,
                updatedAt: p.updatedAt,
                data: {
                    name: p.name,
                    isSmart: p.isSmart,
                    rules: p.rules,
                    sortBy: p.sortBy,
                    sortDir: p.sortDir,
                    limitCount: p.limitCount,
                    tracks: p.deleted ? [] : mergePlaylistKeys(localKeys, remoteKeys, absent),
                },
            };
        });
    return { items, playlists };
}

let running: Promise<{ items: number; playlists: number }> | null = null;

/**
 * Two-way sync (REQ 58–60): applies newer remote data and uploads newer local data; conflicts are
 * resolved by "last write wins" using modification times. Concurrent calls share one run.
 */
export function syncNow(): Promise<{ items: number; playlists: number }> {
    running ??= runSync().finally(() => {
        running = null;
    });
    return running;
}

async function runSync(): Promise<{ items: number; playlists: number }> {
    const startedAt = Date.now();
    // The server selects downloads by the time of the edit on the device, not by when the edit
    // reached it, so an incremental download (`since`) misses edits uploaded late (made offline,
    // or before that device's next sync). Every sync therefore downloads the full state and then
    // uploads exactly what is newer here, which also covers tracks whose key changed by analysis.
    const remote = await syncApi.sync([], [], 0);
    const applied = applyRemote(remote);
    const { items, playlists } = localChanges(remote);
    for (
        let i = 0;
        i * ITEMS_PER_REQUEST < items.length || i * PLAYLISTS_PER_REQUEST < playlists.length;
        i++
    ) {
        await syncApi.sync(
            items.slice(i * ITEMS_PER_REQUEST, (i + 1) * ITEMS_PER_REQUEST),
            playlists.slice(i * PLAYLISTS_PER_REQUEST, (i + 1) * PLAYLISTS_PER_REQUEST),
            remote.serverTime
        );
    }

    kvSet(UNMATCHED_KEY, applied.unmatched ? "1" : null);
    kvSet(LEGACY_SINCE_KEY, null);
    kvSet(LAST_KEY, String(startedAt));
    useLastSyncStore.setState({ at: startedAt });
    refreshLibrary();
    usePlaylistStore.getState().load();
    return { items: applied.items, playlists: applied.playlists };
}

export function lastSyncAt(): number | null {
    const v = kvGet(LAST_KEY);
    return v ? Number(v) : null;
}

/** Time of the last successful sync, observable (null until a sync ran in this session). */
export const useLastSyncStore = create<{ at: number | null }>(() => ({ at: null }));

/** Last sync time for screens: follows syncs that run while the screen is open. */
export function useLastSync(): number | null {
    const at = useLastSyncStore((s) => s.at);
    return at ?? lastSyncAt();
}

/**
 * True when the last sync got remote data for tracks that were not on this device and tracks
 * were added since then (typically: the first sync ran while the library was being scanned).
 */
export function hasPendingSyncData(): boolean {
    if (!kvGet(UNMATCHED_KEY)) return false;
    const last = lastSyncAt() ?? 0;
    return getCachedTracks().some((t) => (t.addedAt ?? 0) >= last);
}

/** Forgets the sync state of the account that signed out. */
export function resetSyncState() {
    kvSet(UNMATCHED_KEY, null);
    kvSet(LAST_KEY, null);
    useLastSyncStore.setState({ at: null });
    kvSet(LEGACY_SINCE_KEY, null);
}
