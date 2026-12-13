import {
    refreshQueue,
    RESTART_ON_PREVIOUS_S,
    upNext,
    usePlayerStore,
} from "../../src/store/usePlayerStore";
import type { MusicTrack } from "../../src/data/music";

// Mock the tracks data
const mockTracks: MusicTrack[] = [
    {
        assetId: "1",
        title: "Track 1",
        artist: "Artist 1",
        duration: 100,
        sourceUri: "file://1",
        color: "#000",
    },
    {
        assetId: "2",
        title: "Track 2",
        artist: "Artist 2",
        duration: 200,
        sourceUri: "file://2",
        color: "#000",
    },
    {
        assetId: "3",
        title: "Track 3",
        artist: "Artist 3",
        duration: 300,
        sourceUri: "file://3",
        color: "#000",
    },
];

describe("usePlayerStore", () => {
    beforeEach(() => {
        // Reset the store state before each test
        usePlayerStore.setState({
            queue: [],
            currentIndex: -1,
            activeTrack: null,
            playerInstance: null,
            playRequest: 0,
            shuffle: false,
            repeat: "all",
            unshuffledQueue: [],
        });
    });

    describe("setQueue", () => {
        it("sets the queue and requests playback", () => {
            usePlayerStore.getState().setQueue(mockTracks, 0);

            const state = usePlayerStore.getState();
            expect(state.queue).toEqual(mockTracks);
            expect(state.currentIndex).toBe(0);
            expect(state.activeTrack).toEqual(mockTracks[0]);
            expect(state.playRequest).toBe(1);
        });

        it("requests playback again when the same track is selected again", () => {
            usePlayerStore.getState().setQueue(mockTracks, 1);
            usePlayerStore.getState().setQueue(mockTracks, 1);
            expect(usePlayerStore.getState().playRequest).toBe(2);
        });
    });

    describe("playNext", () => {
        it("should do nothing if queue is empty", () => {
            usePlayerStore.getState().playNext();

            const state = usePlayerStore.getState();
            expect(state.currentIndex).toBe(-1);
            expect(state.activeTrack).toBeNull();
        });

        it("should play the next track and loop to the start", () => {
            usePlayerStore.getState().setQueue(mockTracks, 2);
            usePlayerStore.getState().playNext();

            const state = usePlayerStore.getState();
            expect(state.currentIndex).toBe(0);
            expect(state.activeTrack).toEqual(mockTracks[0]);
            expect(state.playRequest).toBe(2);
        });

        it("stops at the end of the queue with repeat off", () => {
            usePlayerStore.setState({ repeat: "off" });
            usePlayerStore.getState().setQueue(mockTracks, 2);
            usePlayerStore.getState().playNext();

            const state = usePlayerStore.getState();
            expect(state.currentIndex).toBe(2);
            expect(state.playRequest).toBe(1);
        });
    });

    describe("playPrevious", () => {
        it("should play the previous track and loop to the end", () => {
            usePlayerStore.getState().setQueue(mockTracks, 0);
            usePlayerStore.getState().playPrevious();

            const state = usePlayerStore.getState();
            expect(state.currentIndex).toBe(2);
            expect(state.activeTrack).toEqual(mockTracks[2]);
            expect(state.playRequest).toBe(2);
        });
    });

    describe("selectTrackById", () => {
        it("should select the correct track", () => {
            usePlayerStore.getState().setQueue(mockTracks, 0);
            usePlayerStore.getState().selectTrackById("2");

            const state = usePlayerStore.getState();
            expect(state.currentIndex).toBe(1);
            expect(state.activeTrack).toEqual(mockTracks[1]);
        });
    });

    describe("upNext", () => {
        const ids = (tracks: MusicTrack[]) => tracks.map((t) => t.assetId);

        it("wraps around to the start of the queue when the queue repeats", () => {
            expect(ids(upNext(mockTracks, 1, "all"))).toEqual(["3", "1"]);
            expect(ids(upNext(mockTracks, 1, "one"))).toEqual(["3", "1"]);
        });

        it("lists only the remaining tracks with repeat off, as playback stops at the end", () => {
            expect(ids(upNext(mockTracks, 1, "off"))).toEqual(["3"]);
            expect(upNext(mockTracks, 2, "off")).toEqual([]);
        });

        it("is empty for an empty queue", () => {
            expect(upNext([], -1, "all")).toEqual([]);
        });
    });

    describe("handleTrackFinished", () => {
        it("replays with repeat one, stops at the end with repeat off, otherwise advances", () => {
            usePlayerStore.getState().setQueue(mockTracks, 2);
            usePlayerStore.setState({ repeat: "one" });
            expect(usePlayerStore.getState().handleTrackFinished()).toBe("replay");
            usePlayerStore.setState({ repeat: "off" });
            expect(usePlayerStore.getState().handleTrackFinished()).toBe("stop");
            expect(usePlayerStore.getState().currentIndex).toBe(2);
            usePlayerStore.setState({ repeat: "all" });
            expect(usePlayerStore.getState().handleTrackFinished()).toBe("next");
            expect(usePlayerStore.getState().currentIndex).toBe(0);
        });
    });

    describe("toggleShuffle", () => {
        it("keeps the current track first and restores the original order when switched off", () => {
            usePlayerStore.getState().setQueue(mockTracks, 1);
            usePlayerStore.getState().toggleShuffle();
            let state = usePlayerStore.getState();
            expect(state.queue[0]).toBe(mockTracks[1]);
            expect(state.currentIndex).toBe(0);
            expect(state.playRequest).toBe(1); // the playing track is not restarted

            usePlayerStore.getState().toggleShuffle();
            state = usePlayerStore.getState();
            expect(state.queue).toEqual(mockTracks);
            expect(state.currentIndex).toBe(1);
        });
    });

    describe("updateQueueTracks", () => {
        it("refreshes the unshuffled queue too, so turning shuffle off keeps edited data", () => {
            usePlayerStore.setState({ shuffle: false, unshuffledQueue: [] });
            usePlayerStore.getState().setQueue(mockTracks, 0);
            usePlayerStore.getState().toggleShuffle();
            const edited = mockTracks.map((t) => ({ ...t, title: `${t.title} (edited)` }));
            usePlayerStore.getState().updateQueueTracks(edited);
            usePlayerStore.getState().toggleShuffle();

            const titles = usePlayerStore.getState().queue.map((t) => t.title);
            expect(titles).toEqual(edited.map((t) => t.title));
        });

        it("drops deleted files from the queue, so 'next' skips them", () => {
            const four = [...mockTracks, { ...mockTracks[0]!, assetId: "4", title: "Track 4" }];
            usePlayerStore.getState().setQueue(four, 0);
            // Track 2 was deleted; the rescanned library no longer has it.
            usePlayerStore.getState().updateQueueTracks(four.filter((t) => t.assetId !== "2"));

            const state = usePlayerStore.getState();
            expect(state.queue.map((t) => t.assetId)).toEqual(["1", "3", "4"]);
            expect(state.currentIndex).toBe(0);
            state.playNext();
            expect(usePlayerStore.getState().activeTrack?.assetId).toBe("3");
        });

        it("keeps the playing track when its file is gone, and the position after it", () => {
            usePlayerStore.getState().setQueue(mockTracks, 1);
            usePlayerStore
                .getState()
                .updateQueueTracks(mockTracks.filter((t) => t.assetId !== "2"));

            const state = usePlayerStore.getState();
            expect(state.activeTrack?.assetId).toBe("2");
            expect(state.queue.map((t) => t.assetId)).toEqual(["1", "2", "3"]);
            expect(state.currentIndex).toBe(1);
            state.playNext();
            // Once playback has moved on, the next refresh drops the missing track.
            usePlayerStore
                .getState()
                .updateQueueTracks(mockTracks.filter((t) => t.assetId !== "2"));
            expect(usePlayerStore.getState().queue.map((t) => t.assetId)).toEqual(["1", "3"]);
            expect(usePlayerStore.getState().currentIndex).toBe(1);
        });

        it("drops deleted files from the unshuffled order too", () => {
            usePlayerStore.getState().setQueue(mockTracks, 0);
            usePlayerStore.getState().toggleShuffle();
            usePlayerStore
                .getState()
                .updateQueueTracks(mockTracks.filter((t) => t.assetId !== "3"));
            usePlayerStore.getState().toggleShuffle();
            expect(usePlayerStore.getState().queue.map((t) => t.assetId)).toEqual(["1", "2"]);
        });
    });

    describe("refreshQueue", () => {
        it("returns the fresh data and the new current position", () => {
            const byId = new Map(mockTracks.slice(1).map((t) => [t.assetId, t]));
            const result = refreshQueue(mockTracks, 2, byId);
            expect(result.tracks.map((t) => t.assetId)).toEqual(["2", "3"]);
            expect(result.currentIndex).toBe(1);
        });

        it("has no current position for a queue without one", () => {
            const byId = new Map(mockTracks.map((t) => [t.assetId, t]));
            expect(refreshQueue(mockTracks, -1, byId).currentIndex).toBe(-1);
        });
    });

    describe("playPrevious restart rules", () => {
        it("restarts the current track after a few seconds instead of going back", () => {
            usePlayerStore.getState().setQueue(mockTracks, 1);
            usePlayerStore.getState().playPrevious(RESTART_ON_PREVIOUS_S + 1);
            const state = usePlayerStore.getState();
            expect(state.currentIndex).toBe(1);
            expect(state.playRequest).toBe(2);
        });

        it("goes back at the beginning of a track", () => {
            usePlayerStore.getState().setQueue(mockTracks, 1);
            usePlayerStore.getState().playPrevious(1);
            expect(usePlayerStore.getState().currentIndex).toBe(0);
        });

        it("does not wrap to the last track when the queue does not repeat", () => {
            usePlayerStore.setState({ repeat: "off" });
            usePlayerStore.getState().setQueue(mockTracks, 0);
            usePlayerStore.getState().playPrevious(0);
            const state = usePlayerStore.getState();
            expect(state.currentIndex).toBe(0);
            expect(state.playRequest).toBe(2); // restarted
        });
    });
});
