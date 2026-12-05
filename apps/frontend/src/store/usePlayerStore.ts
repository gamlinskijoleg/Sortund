import { findDuplicates, type DuplicateGroup } from "../library/duplicates";
import { create } from "zustand";
import type { MusicTrack } from "../data/types";
import { AudioPlayer } from "expo-audio";

export type RepeatMode = "off" | "all" | "one";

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
    playPrevious: () => void;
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
        // Keep queue entries in sync with edited track data (titles, artwork).
        const byId = new Map(tracks.map((t) => [t.assetId, t]));
        const { activeTrack, tracks: queue, originalTracks } = get();
        const { visible, groups } = findDuplicates(tracks);
        set({
            libraryTracks: visible,
            allTracks: tracks,
            duplicateGroups: groups,
            tracks: queue.map((t) => byId.get(t.assetId) ?? t),
            originalTracks: originalTracks.map((t) => byId.get(t.assetId) ?? t),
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

    playPrevious: () => {
        const { tracks, currentIndex } = get();
        if (tracks.length === 0) return;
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
