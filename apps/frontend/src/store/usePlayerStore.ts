import { create } from "zustand";
import type { MusicTrack } from "../data/types";
import { AudioPlayer } from "expo-audio";

export type RepeatMode = "off" | "all" | "one";

/** After this much of a track, "previous" restarts it instead of going back (seconds). */
export const RESTART_ON_PREVIOUS_S = 3;

interface PlayerState {
    queue: MusicTrack[];
    /** The queue in its original order, restored when shuffle is switched off. */
    unshuffledQueue: MusicTrack[];
    currentIndex: number;
    activeTrack: MusicTrack | null;
    playerInstance: AudioPlayer | null;
    isPlaying: boolean;
    /**
     * Bumped every time the user (or auto-advance) asks to start `activeTrack` from the beginning.
     * The audio glue starts playback on every change, so re-selecting the same track restarts it,
     * while edits of track data (library re-scan, shuffle) do not interrupt playback.
     */
    playRequest: number;
    shuffle: boolean;
    repeat: RepeatMode;

    setPlayerInstance: (player: AudioPlayer) => void;
    setIsPlaying: (playing: boolean) => void;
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

    /**
     * The library was reloaded: queue entries get the fresh track data (titles, artwork) and
     * entries whose files are gone are dropped; the playing track stays until playback moves on.
     */
    updateQueueTracks: (library: MusicTrack[]) => void;
}

const NEXT_REPEAT: Record<RepeatMode, RepeatMode> = { off: "all", all: "one", one: "off" };

/** Fisher–Yates shuffle that keeps `first` at position 0. */
export function shuffleQueue(tracks: MusicTrack[], first: MusicTrack | null): MusicTrack[] {
    const rest = tracks.filter((t) => t !== first);
    for (let i = rest.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const a = rest[i];
        const b = rest[j];
        if (a && b) [rest[i], rest[j]] = [b, a];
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
    queue: [],
    unshuffledQueue: [],
    currentIndex: -1,
    activeTrack: null,
    playerInstance: null,
    isPlaying: false,
    playRequest: 0,
    shuffle: false,
    repeat: "all",

    updateQueueTracks: (library) => {
        const byId = new Map(library.map((t) => [t.assetId, t]));
        const { activeTrack, queue, unshuffledQueue, currentIndex } = get();
        const refreshed = refreshQueue(queue, currentIndex, byId);
        const activeId = activeTrack?.assetId;
        // The unshuffled order has no current position; it keeps the playing track by id.
        const unshuffled = unshuffledQueue
            .map((t) => byId.get(t.assetId) ?? (t.assetId === activeId ? t : undefined))
            .filter((t): t is MusicTrack => t !== undefined);
        set({
            queue: refreshed.tracks,
            currentIndex: refreshed.currentIndex,
            unshuffledQueue: unshuffled,
            activeTrack: activeTrack ? (byId.get(activeTrack.assetId) ?? activeTrack) : null,
        });
    },
    setPlayerInstance: (playerInstance) => set({ playerInstance }),
    setIsPlaying: (isPlaying) => {
        if (get().isPlaying !== isPlaying) set({ isPlaying });
    },

    setQueue: (queue, startIndex) => {
        const track = queue[startIndex] || null;
        const playRequest = get().playRequest + 1;
        if (get().shuffle && queue.length > 1) {
            set({
                unshuffledQueue: queue,
                queue: shuffleQueue(queue, track),
                currentIndex: track ? 0 : -1,
                activeTrack: track,
                playRequest,
            });
            return;
        }
        set({
            queue,
            unshuffledQueue: queue,
            currentIndex: startIndex,
            activeTrack: track,
            playRequest,
        });
    },

    playNext: () => {
        const { queue, currentIndex, repeat } = get();
        if (queue.length === 0) return;
        const atEnd = currentIndex + 1 >= queue.length;
        if (atEnd && repeat === "off") return;
        const nextIndex = atEnd ? 0 : currentIndex + 1;
        const next = queue[nextIndex];
        if (!next) return;
        set({
            currentIndex: nextIndex,
            activeTrack: next,
            playRequest: get().playRequest + 1,
        });
    },

    handleTrackFinished: () => {
        const { repeat, queue, currentIndex } = get();
        if (repeat === "one") return "replay";
        if (repeat === "off" && currentIndex + 1 >= queue.length) return "stop";
        get().playNext();
        return "next";
    },

    playPrevious: (positionSeconds = 0) => {
        const { queue, currentIndex, repeat, activeTrack } = get();
        if (queue.length === 0) return;
        // Restart the current track when it has played a while, and at the start of a queue that
        // does not repeat (only a repeating queue wraps around, as "next" does at its end).
        if (
            activeTrack &&
            (positionSeconds > RESTART_ON_PREVIOUS_S || (repeat === "off" && currentIndex <= 0))
        ) {
            set({ playRequest: get().playRequest + 1 });
            return;
        }
        const prevIndex = (currentIndex - 1 + queue.length) % queue.length;
        const previous = queue[prevIndex];
        if (!previous) return;
        set({
            currentIndex: prevIndex,
            activeTrack: previous,
            playRequest: get().playRequest + 1,
        });
    },

    selectTrackById: (assetId) => {
        const { queue } = get();
        const index = queue.findIndex((t) => t.assetId === assetId);
        const track = queue[index];
        if (track) {
            set({
                currentIndex: index,
                activeTrack: track,
                playRequest: get().playRequest + 1,
            });
        }
    },

    toggleShuffle: () => {
        const { shuffle, queue, unshuffledQueue, activeTrack } = get();
        if (!shuffle) {
            const shuffled = shuffleQueue(queue, activeTrack);
            set({
                shuffle: true,
                unshuffledQueue: queue,
                queue: shuffled,
                currentIndex: activeTrack ? 0 : -1,
            });
        } else {
            const restored = unshuffledQueue.length ? unshuffledQueue : queue;
            const index = activeTrack
                ? restored.findIndex((t) => t.assetId === activeTrack.assetId)
                : -1;
            set({ shuffle: false, queue: restored, currentIndex: index });
        }
    },

    cycleRepeat: () => {
        set({ repeat: NEXT_REPEAT[get().repeat] });
    },
}));
