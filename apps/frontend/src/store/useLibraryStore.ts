import { create } from "zustand";
import type { MusicTrack } from "../data/types";
import { findDuplicates, type DuplicateGroup } from "../library/duplicates";
import { usePlayerStore } from "./usePlayerStore";

interface LibraryState {
    /** The library without hidden duplicates: what lists, filters, playlists and analysis show. */
    tracks: MusicTrack[];
    /** Every scanned file, hidden duplicates included: look tracks up by id here. */
    allTracks: MusicTrack[];
    /** Groups of identical files (the same audio in several folders). */
    duplicateGroups: DuplicateGroup[];
    isLoading: boolean;
    /** The device scan has started in this session. */
    hasSynced: boolean;

    setTracks: (tracks: MusicTrack[]) => void;
    setLoading: (loading: boolean) => void;
    setHasSynced: (synced: boolean) => void;
}

export const useLibraryStore = create<LibraryState>((set) => ({
    tracks: [],
    allTracks: [],
    duplicateGroups: [],
    isLoading: true,
    hasSynced: false,

    setTracks: (tracks) => {
        const { visible, groups } = findDuplicates(tracks);
        set({ tracks: visible, allTracks: tracks, duplicateGroups: groups });
        usePlayerStore.getState().updateQueueTracks(tracks);
    },
    setLoading: (isLoading) => set({ isLoading }),
    setHasSynced: (hasSynced) => set({ hasSynced }),
}));
