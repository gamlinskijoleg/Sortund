import { playQueue } from "../../src/player/play-queue";
import { usePlayerStore } from "../../src/store/usePlayerStore";
import type { MusicTrack } from "../../src/data/types";

const tracks: MusicTrack[] = ["1", "2", "3", "4"].map((id) => ({
    assetId: id,
    title: `Track ${id}`,
    artist: "Artist",
    duration: 1000,
    sourceUri: `file://${id}`,
    color: "#000",
}));

beforeEach(() => {
    usePlayerStore.setState({
        queue: [],
        unshuffledQueue: [],
        currentIndex: -1,
        activeTrack: null,
        shuffle: false,
        playRequest: 0,
    });
});

describe("playQueue", () => {
    it("tapping a track keeps the shuffle mode the user switched on", () => {
        usePlayerStore.getState().toggleShuffle();
        playQueue(tracks, 2);

        const state = usePlayerStore.getState();
        expect(state.shuffle).toBe(true);
        expect(state.activeTrack).toBe(tracks[2]);
        expect(state.currentIndex).toBe(0);
        expect(state.unshuffledQueue).toBe(tracks);
    });

    it("tapping a track keeps the queue in order when shuffle is off", () => {
        playQueue(tracks, 2);
        const state = usePlayerStore.getState();
        expect(state.shuffle).toBe(false);
        expect(state.queue).toBe(tracks);
        expect(state.currentIndex).toBe(2);
    });

    it("an explicit 'Play' (shuffle = false) switches shuffle off and starts in order", () => {
        usePlayerStore.getState().toggleShuffle();
        playQueue(tracks, 0, false);
        const state = usePlayerStore.getState();
        expect(state.shuffle).toBe(false);
        expect(state.queue).toBe(tracks);
        expect(state.activeTrack).toBe(tracks[0]);
    });

    it("'Shuffle' (shuffle = true) switches shuffle on", () => {
        playQueue(tracks, 0, true);
        const state = usePlayerStore.getState();
        expect(state.shuffle).toBe(true);
        expect([...state.queue].sort((a, b) => a.assetId.localeCompare(b.assetId))).toEqual(tracks);
    });

    it("ignores an empty list", () => {
        playQueue([], 0);
        expect(usePlayerStore.getState().playRequest).toBe(0);
    });
});

describe("repeat mode", () => {
    it("cycles off, all, one and back to off", () => {
        usePlayerStore.setState({ repeat: "off" });
        const seen = [1, 2, 3].map(() => {
            usePlayerStore.getState().cycleRepeat();
            return usePlayerStore.getState().repeat;
        });
        expect(seen).toEqual(["all", "one", "off"]);
    });
});
