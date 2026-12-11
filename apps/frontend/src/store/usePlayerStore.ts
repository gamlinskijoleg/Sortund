import { findDuplicates, type DuplicateGroup } from "../library/duplicates";
import { create } from "zustand";
import type { MusicTrack } from "../data/types";
import { AudioPlayer } from "expo-audio";

export type RepeatMode = "off" | "all" | "one";

/** After this much of a track, "previous" restarts it instead of going back (seconds). */
export const RESTART_ON_PREVIOUS_S = 3;

interface PlayerState {
    tracks: MusicTrack[];
    /** Queue in its original order, restored when shuffle is switched off. */
    originalTracks: MusicTrack[];
    currentIndex: number;
    activeTrack: MusicTrack | null;
    playerInstance: AudioPlayer | null;
    /**
     * Bumped every time the user (or auto-advance) asks to start `activeTrack` from the beginning.
     * The audio glue starts playback on every change, so re-selecting the same track restarts it,
     * while edits of track data (library re-scan, shuffle) do not interrupt playback.
     */
    playRequest: number;
    shuffle: boolean;
    repeat: RepeatMode;

    // Library cache
    /** Library without hidden duplicates: what lists, filters, smart playlists and analysis use. */
    libraryTracks: MusicTrack[];
    /** Every scanned file, including hidden duplicates; use it to look tracks up by id. */
    allTracks: MusicTrack[];
    /** Groups of identical files (the same audio in several folders). */
    duplicateGroups: DuplicateGroup[];
    isLibraryLoading: boolean;
    hasSynced: boolean;

    setPlayerInstance: (player: AudioPlayer) => void;
    setQueue: (tracks: MusicTrack[], startIndex: number) => void;
    playNext: () => void;
    /** Called when a track ends by itself — honours "repeat one" and "repeat off". */
    handleTrackFinished: () => "replay" | "next" | "stop";
    /**
     * "Previous" button. `positionSeconds` is how far the current track has played: past a few
     * seconds the button restarts it (like other players) instead of going back.
     */
    playPrevious: (positionSeconds?: number) => void;
    selectTrackById: (assetId: string) => void;
    toggleShuffle: () => void;
    cycleRepeat: () => void;

    setLibraryTracks: (tracks: MusicTrack[]) => void;
    setLibraryLoading: (loading: boolean) => void;
    setHasSynced: (synced: boolean) => void;
}

/** Fisher–Yates shuffle that keeps `first` at position 0. */
export function shuffleQueue(tracks: MusicTrack[], first: MusicTrack | null): MusicTrack[] {
    const rest = tracks.filter((t) => t !== first);
    for (let i = rest.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [rest[i], rest[j]] = [rest[j]!, rest[i]!];
    }
    return first ? [first, ...rest] : rest;
}

/**
 * A queue after a library refresh: entries get the fresh track data, and tracks whose files are
 * gone (deleted, moved) are dropped, so "next" never lands on a missing file. The track at
 * `currentIndex` stays even when its file is gone: it is loaded in the player and plays on.
 * Returns the new queue and the position of the current entry in it.
 */
export function refreshQueue(
    queue: readonly MusicTrack[],
    currentIndex: number,
    byId: ReadonlyMap<string, MusicTrack>
): { tracks: MusicTrack[]; currentIndex: number } {
    const tracks: MusicTrack[] = [];
    let index = -1;
    queue.forEach((track, i) => {
        const fresh = byId.get(track.assetId);
        if (i === currentIndex) {
            index = tracks.length;
            tracks.push(fresh ?? track);
        } else if (fresh) {
            tracks.push(fresh);
        }
    });
    return { tracks, currentIndex: index };
}

/** Tracks that will play after the current one, in order (the "Up next" list). */
export function upNext(tracks: MusicTrack[], currentIndex: number, repeat: RepeatMode) {
    const after = tracks.slice(currentIndex + 1);
    // Like playNext: only a repeating queue continues from its start.
    return repeat === "off" ? after : after.concat(tracks.slice(0, Math.max(0, currentIndex)));
}

export const usePlayerStore = create<PlayerState>((set, get) => ({
    tracks: [],
    originalTracks: [],
    currentIndex: -1,
    activeTrack: null,
    playerInstance: null,
    playRequest: 0,
    shuffle: false,
    repeat: "all",

    libraryTracks: [],
    allTracks: [],
    duplicateGroups: [],
    isLibraryLoading: true,
    hasSynced: false,

    setLibraryTracks: (tracks) => {
        // Keep queue entries in sync with edited track data (titles, artwork) and drop entries
        // whose files are gone; the playing track itself stays until playback moves on.
        const byId = new Map(tracks.map((t) => [t.assetId, t]));
        const { activeTrack, tracks: queue, originalTracks, currentIndex } = get();
        const { visible, groups } = findDuplicates(tracks);
        const refreshed = refreshQueue(queue, currentIndex, byId);
        const activeId = activeTrack?.assetId;
        // The unshuffled order has no current position; it keeps the playing track by id.
        const original = originalTracks
            .map((t) => byId.get(t.assetId) ?? (t.assetId === activeId ? t : undefined))
            .filter((t): t is MusicTrack => t !== undefined);
        set({
            libraryTracks: visible,
            allTracks: tracks,
            duplicateGroups: groups,
            tracks: refreshed.tracks,
            currentIndex: refreshed.currentIndex,
            originalTracks: original,
            activeTrack: activeTrack ? (byId.get(activeTrack.assetId) ?? activeTrack) : null,
        });
    },
    setLibraryLoading: (loading) => set({ isLibraryLoading: loading }),
    setHasSynced: (synced) => set({ hasSynced: synced }),
    setPlayerInstance: (playerInstance) => set({ playerInstance }),

    setQueue: (tracks, startIndex) => {
        const track = tracks[startIndex] || null;
        const playRequest = get().playRequest + 1;
        if (get().shuffle && tracks.length > 1) {
            set({
                originalTracks: tracks,
                tracks: shuffleQueue(tracks, track),
                currentIndex: track ? 0 : -1,
                activeTrack: track,
                playRequest,
            });
            return;
        }
        set({
            tracks,
            originalTracks: tracks,
            currentIndex: startIndex,
            activeTrack: track,
            playRequest,
        });
    },

    playNext: () => {
        const { tracks, currentIndex, repeat } = get();
        if (tracks.length === 0) return;
        const atEnd = currentIndex + 1 >= tracks.length;
        if (atEnd && repeat === "off") return;
        const nextIndex = atEnd ? 0 : currentIndex + 1;
        set({
            currentIndex: nextIndex,
            activeTrack: tracks[nextIndex]!,
            playRequest: get().playRequest + 1,
        });
    },

    handleTrackFinished: () => {
        const { repeat, tracks, currentIndex } = get();
        if (repeat === "one") return "replay";
        if (repeat === "off" && currentIndex + 1 >= tracks.length) return "stop";
        get().playNext();
        return "next";
    },

    playPrevious: (positionSeconds = 0) => {
        const { tracks, currentIndex, repeat, activeTrack } = get();
        if (tracks.length === 0) return;
        // Restart the current track when it has played a while, and at the start of a queue that
        // does not repeat (only a repeating queue wraps around, as "next" does at its end).
        if (
            activeTrack &&
            (positionSeconds > RESTART_ON_PREVIOUS_S || (repeat === "off" && currentIndex <= 0))
        ) {
            set({ playRequest: get().playRequest + 1 });
            return;
        }
        const prevIndex = (currentIndex - 1 + tracks.length) % tracks.length;
        set({
            currentIndex: prevIndex,
            activeTrack: tracks[prevIndex]!,
            playRequest: get().playRequest + 1,
        });
    },

    selectTrackById: (assetId) => {
        const { tracks } = get();
        const index = tracks.findIndex((t) => t.assetId === assetId);
        if (index !== -1) {
            set({
                currentIndex: index,
                activeTrack: tracks[index]!,
                playRequest: get().playRequest + 1,
            });
        }
    },

    toggleShuffle: () => {
        const { shuffle, tracks, originalTracks, activeTrack } = get();
        if (!shuffle) {
            const shuffled = shuffleQueue(tracks, activeTrack);
            set({
                shuffle: true,
                originalTracks: tracks,
                tracks: shuffled,
                currentIndex: activeTrack ? 0 : -1,
            });
        } else {
            const restored = originalTracks.length ? originalTracks : tracks;
            const index = activeTrack
                ? restored.findIndex((t) => t.assetId === activeTrack.assetId)
                : -1;
            set({ shuffle: false, tracks: restored, currentIndex: index });
        }
    },

    cycleRepeat: () => {
        const order: RepeatMode[] = ["off", "all", "one"];
        const { repeat } = get();
        set({ repeat: order[(order.indexOf(repeat) + 1) % order.length]! });
    },
}));
