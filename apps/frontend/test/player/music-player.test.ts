/**
 * Tests for the glue between the player store, expo-audio, the media notification
 * (expo-media-control) and the listening history (src/player/music-player.ts).
 * Native modules are mocked; each test loads fresh modules because music-player keeps
 * module-level state.
 */
import type { MusicTrack } from "../../src/data/types";

type StatusListener = (status: Record<string, unknown>) => void;
type MediaListener = (event: { command: string; data?: unknown; timestamp: number }) => void;

interface FakePlayer {
    playing: boolean;
    currentTime: number;
    replace: jest.Mock;
    play: jest.Mock;
    pause: jest.Mock;
    seekTo: jest.Mock;
    addListener: jest.Mock;
    statusListener: StatusListener | null;
    /** Order of calls, e.g. ["replace:file://1", "play", "pause", "seekTo:0"]. */
    calls: string[];
}

let mockPlayer: FakePlayer;
let mockUpdateMetadata: () => Promise<void>;
let mockMediaListener: MediaListener | null;
const mockUpdatePlaybackState = jest.fn((..._args: unknown[]) => Promise.resolve());
const mockSetAudioMode = jest.fn((_mode: Record<string, unknown>) => Promise.resolve());
const mockInsertListen = jest.fn((..._args: unknown[]) => 1);
/** Metadata objects sent to the notification, oldest first. */
let mockMetadata: Record<string, unknown>[];
const mockToggleFavourite = jest.fn((_assetId: string): void => undefined);

jest.mock("expo-audio", () => ({
    createAudioPlayer: jest.fn(() => mockPlayer),
    setAudioModeAsync: (mode: Record<string, unknown>) => mockSetAudioMode(mode),
}));

jest.mock("expo-media-control", () => ({
    enableMediaControls: jest.fn(() => Promise.resolve()),
    updateMetadata: jest.fn((metadata: Record<string, unknown>) => {
        mockMetadata.push(metadata);
        return mockUpdateMetadata();
    }),
    updatePlaybackState: (...args: unknown[]) => mockUpdatePlaybackState(...args),
    addListener: (listener: MediaListener) => {
        mockMediaListener = listener;
        return () => undefined;
    },
    Command: {
        PLAY: "play",
        PAUSE: "pause",
        NEXT_TRACK: "nextTrack",
        PREVIOUS_TRACK: "previousTrack",
        SEEK: "seek",
        SET_RATING: "setRating",
    },
    RatingType: { HEART: "heart" },
    PlaybackState: { PLAYING: 2, PAUSED: 3, BUFFERING: 4 },
}));

jest.mock("react-native", () => {
    // Only Image is replaced; the rest (Platform etc.) stays real for jest-expo's setup.
    const actual = jest.requireActual<Record<string | symbol, unknown>>("react-native");
    const image = { resolveAssetSource: () => ({ uri: "asset:/icon.png" }) };
    return new Proxy(actual, {
        get: (target, key): unknown => (key === "Image" ? image : target[key]),
    });
});

jest.mock("@/utils/logger", () => ({
    log: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

// The real toggleFavourite writes SQLite and refreshes the store; the test does the refresh.
jest.mock("../../src/data/library", () => ({
    toggleFavourite: (assetId: string) => mockToggleFavourite(assetId),
}));

jest.mock("../../src/data/db", () => ({
    insertListen: (...args: unknown[]) => mockInsertListen(...args),
    updateListenDuration: jest.fn(),
}));

function makeFakePlayer(): FakePlayer {
    const p: FakePlayer = {
        playing: false,
        currentTime: 0,
        calls: [],
        statusListener: null,
        replace: jest.fn((src: { uri: string }) => {
            p.calls.push(`replace:${src.uri}`);
        }),
        play: jest.fn(() => {
            p.calls.push("play");
            p.playing = true;
        }),
        pause: jest.fn(() => {
            p.calls.push("pause");
            p.playing = false;
        }),
        seekTo: jest.fn((seconds: number) => {
            p.calls.push(`seekTo:${seconds}`);
            return Promise.resolve();
        }),
        addListener: jest.fn((_event: string, cb: StatusListener) => {
            p.statusListener = cb;
            return { remove: () => undefined };
        }),
    };
    return p;
}

const track = (id: string, extra: Partial<MusicTrack> = {}): MusicTrack => ({
    assetId: id,
    title: `Track ${id}`,
    artist: "Artist",
    duration: 1000,
    sourceUri: `file://${id}`,
    artwork: "file:///art.png",
    ...extra,
});

type Store = typeof import("../../src/store/usePlayerStore").usePlayerStore;
type Player = typeof import("../../src/player/music-player");

let store: Store;
let player: Player;

async function settle() {
    // Let pending promises and timers run.
    await jest.advanceTimersByTimeAsync(200);
}

function status(currentTime: number, playing = true, extra: Record<string, unknown> = {}) {
    mockPlayer.statusListener!({
        playing,
        isBuffering: false,
        currentTime,
        playbackRate: 1,
        didJustFinish: false,
        ...extra,
    });
}

function finishTrack() {
    status(1, false, { didJustFinish: true });
}

/** Status updates every 0.5 s of playback from `from` to `to` seconds. */
function listen(from: number, to: number) {
    for (let t = from; t <= to; t += 0.5) {
        status(t);
        jest.advanceTimersByTime(500);
    }
}

const replaceCount = () => mockPlayer.calls.filter((c) => c.startsWith("replace:")).length;

beforeEach(() => {
    jest.useFakeTimers();
    jest.resetModules();
    jest.clearAllMocks();
    mockPlayer = makeFakePlayer();
    mockUpdateMetadata = () => Promise.resolve();
    mockMediaListener = null;
    mockMetadata = [];
    // Fresh modules per test: music-player keeps module-level state.
    jest.isolateModules(() => {
        ({ usePlayerStore: store } = jest.requireActual<{ usePlayerStore: Store }>(
            "../../src/store/usePlayerStore"
        ));
        player = jest.requireActual<Player>("../../src/player/music-player");
    });
    player.initPlayer();
});

afterEach(() => {
    jest.useRealTimers();
});

describe("music-player: (re)starting playback", () => {
    it("restarts a one-track queue when it ends with repeat 'all'", async () => {
        store.setState({ repeat: "all" });
        store.getState().setQueue([track("1")], 0);
        await settle();
        expect(replaceCount()).toBe(1);

        finishTrack();
        await settle();
        expect(replaceCount()).toBe(2);
        expect(mockPlayer.calls.at(-1)).toBe("play");
    });

    it("replays the track from the start with repeat 'one'", async () => {
        store.setState({ repeat: "one" });
        store.getState().setQueue([track("1"), track("2")], 0);
        await settle();
        finishTrack();
        await settle();
        expect(replaceCount()).toBe(1);
        expect(mockPlayer.calls.slice(-2)).toEqual(["seekTo:0", "play"]);
    });

    it("rewinds the last track when the queue ends with repeat 'off', so Play starts it again", async () => {
        store.setState({ repeat: "off" });
        store.getState().setQueue([track("1"), track("2")], 1);
        await settle();
        finishTrack();
        await settle();
        expect(replaceCount()).toBe(1);
        expect(mockPlayer.calls.slice(-2)).toEqual(["pause", "seekTo:0"]);
    });

    it("restarts the current track when it is tapped again in a list", async () => {
        const tracks = [track("1"), track("2")];
        store.getState().setQueue(tracks, 0);
        await settle();
        store.getState().setQueue(tracks, 0);
        await settle();
        expect(replaceCount()).toBe(2);
    });

    it("playPrevious in a one-track queue restarts the track", async () => {
        store.getState().setQueue([track("1")], 0);
        await settle();
        store.getState().playPrevious();
        await settle();
        expect(replaceCount()).toBe(2);
    });

    it("does not restart playback when only track data changes (library re-scan)", async () => {
        store.getState().setQueue([track("1")], 0);
        await settle();
        store.getState().updateQueueTracks([track("1", { title: "Renamed" })]);
        store.getState().toggleShuffle();
        store.getState().cycleRepeat();
        await settle();
        expect(replaceCount()).toBe(1);
    });
});

describe("music-player: starting a track", () => {
    it("starts audio right away, without waiting for the notification metadata", () => {
        mockUpdateMetadata = () => new Promise<void>(() => undefined); // never resolves
        store.getState().setQueue([track("1")], 0);
        expect(mockPlayer.calls).toEqual(["replace:file://1", "play"]);
    });

    it("a pause right after selecting a track keeps it paused", async () => {
        store.getState().setQueue([track("1")], 0);
        player.togglePlayback();
        await settle();
        expect(mockPlayer.calls.at(-1)).toBe("pause");
    });

    it("rapid track switches end on the last selected track", async () => {
        // The first track's metadata update resolves after the second one's.
        const resolvers: (() => void)[] = [];
        mockUpdateMetadata = () => new Promise<void>((resolve) => resolvers.push(resolve));
        const tracks = [track("1"), track("2")];
        store.getState().setQueue(tracks, 0);
        await jest.advanceTimersByTimeAsync(0);
        store.getState().setQueue(tracks, 1);
        await jest.advanceTimersByTimeAsync(0);
        resolvers.at(-1)?.();
        await jest.advanceTimersByTimeAsync(0);
        resolvers[0]?.();
        await settle();
        const replaces = mockPlayer.calls.filter((c) => c.startsWith("replace:"));
        expect(replaces.at(-1)).toBe("replace:file://2");
        expect(mockPlayer.calls.at(-1)).toBe("play");
    });

    it("does not mutate the track object stored in zustand", async () => {
        const original = track("1", { artwork: "data:image/png;base64,AAAA" });
        store.getState().setQueue([original], 0);
        await settle();
        expect(original.artwork).toBe("data:image/png;base64,AAAA");
        expect(store.getState().activeTrack).toBe(original);
    });

    it("configures background playback with persistent audio focus at start-up", () => {
        expect(mockSetAudioMode).toHaveBeenCalledWith(
            expect.objectContaining({
                shouldPlayInBackground: true,
                interruptionMode: "doNotMixPersistent",
            })
        );
    });
});

describe("music-player: media notification", () => {
    it("reports play, pause and seeks, but not every progress tick", async () => {
        store.getState().setQueue([track("1")], 0);
        await settle();
        mockUpdatePlaybackState.mockClear();

        listen(0, 4); // the notification extrapolates the position itself
        expect(mockUpdatePlaybackState).toHaveBeenCalledTimes(1);
        expect(mockUpdatePlaybackState).toHaveBeenLastCalledWith(2, 0, 1);

        status(60); // seek
        expect(mockUpdatePlaybackState).toHaveBeenCalledTimes(2);
        expect(mockUpdatePlaybackState).toHaveBeenLastCalledWith(2, 60, 1);
        expect(store.getState().isPlaying).toBe(true);

        status(60, false); // pause
        expect(store.getState().isPlaying).toBe(false);
        expect(mockUpdatePlaybackState).toHaveBeenCalledTimes(3);
        expect(mockUpdatePlaybackState).toHaveBeenLastCalledWith(3, 60, 1);
    });

    it("reports nothing before a track was started", () => {
        status(0, false);
        expect(mockUpdatePlaybackState).not.toHaveBeenCalled();
    });

    it("handles next / previous / play / pause / seek commands", async () => {
        store.getState().setQueue([track("1"), track("2")], 0);
        await settle();
        mockMediaListener!({ command: "nextTrack", timestamp: 0 });
        expect(store.getState().activeTrack?.assetId).toBe("2");
        mockMediaListener!({ command: "previousTrack", timestamp: 0 });
        expect(store.getState().activeTrack?.assetId).toBe("1");
        await settle();
        mockMediaListener!({ command: "pause", timestamp: 0 });
        expect(mockPlayer.calls.at(-1)).toBe("pause");
        mockMediaListener!({ command: "play", timestamp: 0 });
        expect(mockPlayer.calls.at(-1)).toBe("play");
        mockMediaListener!({ command: "seek", data: { position: 42 }, timestamp: 0 });
        expect(mockPlayer.calls.at(-1)).toBe("seekTo:42");
    });

    it("'previous' restarts a track that has played a while", async () => {
        store.getState().setQueue([track("1"), track("2")], 1);
        await settle();
        mockPlayer.currentTime = 30;
        mockMediaListener!({ command: "previousTrack", timestamp: 0 });
        expect(store.getState().activeTrack?.assetId).toBe("2");
        await settle();
        expect(replaceCount()).toBe(2); // the same track was started again
    });

    it("ignores a seek command without a position", async () => {
        store.getState().setQueue([track("1")], 0);
        await settle();
        mockMediaListener!({ command: "seek", timestamp: 1_700_000_000_000 });
        expect(mockPlayer.calls.some((c) => c.startsWith("seekTo"))).toBe(false);
    });
});

describe("music-player: heart button in the notification", () => {
    /** What toggleFavourite does after its SQLite write: the store gets the refreshed track. */
    function refreshWithFavourite(id: string, isFavourite: boolean) {
        const tracks = store
            .getState()
            .queue.map((x) => (x.assetId === id ? { ...x, isFavourite } : x));
        store.getState().updateQueueTracks(tracks);
    }
    const lastRating = () => mockMetadata.at(-1)?.rating;

    it("sends the favourite flag as a heart rating", async () => {
        store.getState().setQueue([track("1", { isFavourite: true })], 0);
        await settle();
        expect(lastRating()).toEqual({ type: "heart", value: true });
    });

    it("a tap on an empty heart favourites the track and confirms it without restarting it", async () => {
        store.getState().setQueue([track("1"), track("2")], 0);
        await settle();
        mockPlayer.currentTime = 37;
        mockToggleFavourite.mockImplementationOnce((id) => refreshWithFavourite(id, true));

        mockMediaListener!({
            command: "setRating",
            data: { type: "heart", rating: true },
            timestamp: 0,
        });

        expect(mockToggleFavourite).toHaveBeenCalledWith("1");
        expect(lastRating()).toEqual({ type: "heart", value: true });
        // Only the heart changes: the position is kept and the audio is not replaced again.
        expect(mockMetadata.at(-1)?.elapsedTime).toBe(37);
        expect(replaceCount()).toBe(1);
    });

    it("a tap that matches the saved value only confirms it", async () => {
        store.getState().setQueue([track("1", { isFavourite: true })], 0);
        await settle();
        const sent = mockMetadata.length;

        mockMediaListener!({
            command: "setRating",
            data: { type: "heart", rating: true },
            timestamp: 0,
        });

        expect(mockToggleFavourite).not.toHaveBeenCalled();
        expect(mockMetadata).toHaveLength(sent + 1);
        expect(lastRating()).toEqual({ type: "heart", value: true });
    });

    it("ignores rating events without a heart value", async () => {
        store.getState().setQueue([track("1")], 0);
        await settle();
        const sent = mockMetadata.length;
        mockMediaListener!({
            command: "setRating",
            data: { type: "fiveStars", rating: 4 },
            timestamp: 0,
        });
        mockMediaListener!({ command: "setRating", timestamp: 0 });
        expect(mockToggleFavourite).not.toHaveBeenCalled();
        expect(mockMetadata).toHaveLength(sent);
    });

    it("updates the heart when the favourite changes in the app", async () => {
        store.getState().setQueue([track("1")], 0);
        await settle();
        mockPlayer.currentTime = 12;
        refreshWithFavourite("1", true);
        expect(lastRating()).toEqual({ type: "heart", value: true });
        expect(mockMetadata.at(-1)?.elapsedTime).toBe(12);
        expect(replaceCount()).toBe(1);
    });
});

describe("music-player: listening history", () => {
    it("records a listen of the playing track", async () => {
        store.getState().setQueue([track("1")], 0);
        await settle();
        listen(0, 6);
        status(6, false);
        expect(mockInsertListen).toHaveBeenCalledTimes(1);
        expect(mockInsertListen.mock.calls[0]![0]).toBe("1");
    });

    it("playing the last track again after the queue ended is a new listen", async () => {
        store.setState({ repeat: "off" });
        store.getState().setQueue([track("1")], 0);
        await settle();
        listen(0, 6);
        finishTrack();
        await settle();
        player.togglePlayback(); // Play on the rewound last track
        listen(0, 6);
        status(6, false);
        expect(mockInsertListen).toHaveBeenCalledTimes(2);
    });

    it("selecting the playing track again starts a new listen", async () => {
        store.getState().setQueue([track("1")], 0);
        await settle();
        listen(0, 6);
        store.getState().setQueue([track("1")], 0);
        await settle();
        listen(0, 6);
        status(6, false);
        expect(mockInsertListen).toHaveBeenCalledTimes(2);
    });
});
