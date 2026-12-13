import type { MusicTrack } from "../../src/data/types";
import { useLibraryStore } from "../../src/store/useLibraryStore";
import { usePlayerStore } from "../../src/store/usePlayerStore";

function track(assetId: string, over: Partial<MusicTrack> = {}): MusicTrack {
    return {
        assetId,
        title: `Track ${assetId}`,
        artist: "Artist",
        duration: 100,
        sourceUri: `file:///storage/emulated/0/Music/${assetId}.mp3`,
        color: "#000",
        ...over,
    };
}

describe("useLibraryStore", () => {
    beforeEach(() => {
        useLibraryStore.setState({ tracks: [], allTracks: [], duplicateGroups: [] });
        usePlayerStore.setState({
            queue: [],
            unshuffledQueue: [],
            currentIndex: -1,
            activeTrack: null,
        });
    });

    it("hides copies of the same file but keeps every file for lookups by id", () => {
        const original = track("1", { contentHash: "same" });
        const copy = track("2", {
            contentHash: "same",
            sourceUri: "file:///storage/emulated/0/Music/Telegram/2.mp3",
        });

        useLibraryStore.getState().setTracks([original, copy, track("3")]);

        const state = useLibraryStore.getState();
        expect(state.tracks.map((t) => t.assetId)).toEqual(["1", "3"]);
        expect(state.allTracks).toHaveLength(3);
        expect(state.duplicateGroups).toEqual([{ primary: original, copies: [original, copy] }]);
    });

    it("gives the play queue the reloaded track data", () => {
        usePlayerStore.getState().setQueue([track("1"), track("2")], 0);

        useLibraryStore.getState().setTracks([track("1", { title: "Renamed" }), track("2")]);

        const player = usePlayerStore.getState();
        expect(player.queue.map((t) => t.title)).toEqual(["Renamed", "Track 2"]);
        expect(player.activeTrack?.title).toBe("Renamed");
    });

    it("tracks the loading state and whether the scan has started", () => {
        useLibraryStore.getState().setLoading(false);
        useLibraryStore.getState().setHasSynced(true);

        expect(useLibraryStore.getState()).toMatchObject({ isLoading: false, hasSynced: true });
    });
});
