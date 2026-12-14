import { create } from "zustand";
import { randomUUID } from "expo-crypto";
import { getPlaylists, markPlaylistDeleted, savePlaylist, setPlaylistCover } from "../data/db";
import type { Playlist, SmartRules, SortDir, SortKey } from "../data/types";
import { typedKeys } from "../utils/guards";

interface PlaylistState {
    playlists: Playlist[];
    load: () => void;
    create: (name: string, trackIds?: string[]) => Playlist;
    createSmart: (
        name: string,
        rules: SmartRules,
        options: { sortBy?: SortKey; sortDir?: SortDir; limitCount?: number }
    ) => Playlist;
    update: (id: string, changes: Partial<Omit<Playlist, "id" | "createdAt">>) => void;
    remove: (id: string) => void;
    /** Sets (a file URI) or clears (null) the custom cover; not a synchronised edit. */
    setCover: (id: string, coverUri: string | null) => void;
    addTracks: (id: string, assetIds: string[]) => void;
    removeTrack: (id: string, assetId: string) => void;
    move: (id: string, from: number, to: number) => void;
}

/** Regular and smart playlists, stored locally in SQLite. */
export const usePlaylistStore = create<PlaylistState>((set, get) => {
    const find = (id: string) => get().playlists.find((p) => p.id === id);
    const persist = (playlist: Playlist) => {
        savePlaylist(playlist);
        get().load();
    };

    return {
        playlists: [],
        load: () => set({ playlists: getPlaylists() }),

        create: (name, trackIds = []) => {
            const now = Date.now();
            const playlist: Playlist = {
                id: randomUUID(),
                name: name.trim(),
                isSmart: false,
                trackIds: [...new Set(trackIds)],
                createdAt: now,
                updatedAt: now,
            };
            persist(playlist);
            return playlist;
        },

        createSmart: (name, rules, options) => {
            const now = Date.now();
            const playlist: Playlist = {
                id: randomUUID(),
                name: name.trim(),
                isSmart: true,
                rules,
                ...options,
                trackIds: [],
                createdAt: now,
                updatedAt: now,
            };
            persist(playlist);
            return playlist;
        },

        // No-op edits are not written: a newer updatedAt would win sync against real edits elsewhere.
        update: (id, changes) => {
            const current = find(id);
            if (!current) return;
            const changed = typedKeys(changes).some(
                (key) => JSON.stringify(current[key]) !== JSON.stringify(changes[key])
            );
            if (changed) persist({ ...current, ...changes, updatedAt: Date.now() });
        },

        remove: (id) => {
            markPlaylistDeleted(id);
            get().load();
        },

        setCover: (id, coverUri) => {
            setPlaylistCover(id, coverUri);
            get().load();
        },

        addTracks: (id, assetIds) => {
            const current = find(id);
            if (!current) return;
            const added = assetIds.filter(
                (a, i) => !current.trackIds.includes(a) && assetIds.indexOf(a) === i
            );
            if (added.length === 0) return;
            persist({
                ...current,
                trackIds: [...current.trackIds, ...added],
                updatedAt: Date.now(),
            });
        },

        removeTrack: (id, assetId) => {
            const current = find(id);
            if (!current) return;
            persist({
                ...current,
                trackIds: current.trackIds.filter((t) => t !== assetId),
                updatedAt: Date.now(),
            });
        },

        move: (id, from, to) => {
            const current = find(id);
            if (
                !current ||
                from < 0 ||
                from >= current.trackIds.length ||
                to < 0 ||
                to >= current.trackIds.length ||
                from === to
            )
                return;
            const trackIds = [...current.trackIds];
            const [item] = trackIds.splice(from, 1);
            if (item === undefined) return;
            trackIds.splice(to, 0, item);
            persist({ ...current, trackIds, updatedAt: Date.now() });
        },
    };
});
