/**
 * Listening history (REQ 62): only real forward progress while playing is counted.
 */
import { onPlaybackStatus, restartSession } from "../../src/player/listening-tracker";

const mockInsertListen = jest.fn((_assetId: string, _startedAt: number, _ms: number) => 7);
const mockUpdateListenDuration = jest.fn((_id: number, _ms: number) => undefined);

// Hoisted above the import by babel-jest; the mocks are only read when the tracker writes.
jest.mock("../../src/data/db", () => ({
    insertListen: (assetId: string, startedAt: number, ms: number) =>
        mockInsertListen(assetId, startedAt, ms),
    updateListenDuration: (id: number, ms: number) => mockUpdateListenDuration(id, ms),
}));

/** Feeds status updates every 0.25 s of playback from `from` to `to` seconds. */
function listen(assetId: string, from: number, to: number) {
    for (let t = from; t <= to; t += 0.25) onPlaybackStatus(assetId, t, true);
}

/** Duration last written for the listen (insert or update). */
function lastSavedMs(): number | undefined {
    const update = mockUpdateListenDuration.mock.calls.at(-1)?.[1];
    return update ?? mockInsertListen.mock.calls.at(-1)?.[2];
}

beforeEach(() => {
    restartSession();
    jest.clearAllMocks();
});

describe("listening-tracker", () => {
    it("does not record plays shorter than 5 s", () => {
        listen("a", 0, 4.5);
        onPlaybackStatus("a", 4.5, false);
        expect(mockInsertListen).not.toHaveBeenCalled();
    });

    it("saves a play as soon as it counts, so a killed app does not lose it", () => {
        listen("a", 0, 10);
        // no pause, no track change: the app is killed here
        expect(mockInsertListen).toHaveBeenCalledWith("a", expect.any(Number), 5000);
    });

    it("counts only time played forward, not seeks or pauses", () => {
        listen("a", 0, 3);
        listen("a", 120, 123); // seek forward
        onPlaybackStatus("a", 123, false);
        onPlaybackStatus("a", 123, false); // still paused
        listen("a", 60, 62); // seek back while resuming
        onPlaybackStatus("a", 62, false);
        expect(mockInsertListen).toHaveBeenCalledTimes(1);
        expect(lastSavedMs()).toBe(8000);
    });

    it("closes the listen of the previous track when another one starts", () => {
        listen("a", 0, 6);
        listen("b", 0, 2);
        expect(mockInsertListen).toHaveBeenCalledTimes(1);
        expect(mockInsertListen.mock.calls[0]![0]).toBe("a");
        expect(lastSavedMs()).toBe(6000);
    });

    it("restartSession makes the next pass of the same track a new listen", () => {
        listen("a", 0, 6);
        restartSession();
        listen("a", 0, 6);
        onPlaybackStatus("a", 6, false);
        expect(mockInsertListen).toHaveBeenCalledTimes(2);
    });

    it("a listen starts when the audio starts, not when the track was loaded paused", () => {
        jest.useFakeTimers({ now: 1_000_000 });
        try {
            onPlaybackStatus("a", 0, false); // e.g. rewound at the end of the queue
            jest.setSystemTime(1_000_000 + 3_600_000); // Play is pressed an hour later
            listen("a", 0, 6);
            const startedAt = mockInsertListen.mock.calls[0]![1];
            expect(startedAt).toBeGreaterThanOrEqual(1_000_000 + 3_600_000 - 1000);
        } finally {
            jest.useRealTimers();
        }
    });

    it("never throws when the database fails", () => {
        mockInsertListen.mockImplementationOnce(() => {
            throw new Error("disk full");
        });
        expect(() => listen("a", 0, 10)).not.toThrow();
    });
});
