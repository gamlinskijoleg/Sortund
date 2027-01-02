/** The repeat/backoff/background state machine shared by job polling and the sign-in retry. */
import { AppState, type AppStateStatus } from "react-native";
import { createPoller, type PollOutcome } from "../../src/utils/poller";

const appStateListeners: ((state: AppStateStatus) => void)[] = [];
jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    appStateListeners.push(listener);
    return {
        remove: () => {
            const i = appStateListeners.indexOf(listener);
            if (i >= 0) appStateListeners.splice(i, 1);
        },
    };
});

function setAppState(state: AppStateStatus) {
    for (const l of [...appStateListeners]) l(state);
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
}

describe("createPoller", () => {
    const tick = jest.fn<Promise<PollOutcome>, [AbortSignal]>();
    const onError = jest.fn();
    const make = () =>
        createPoller({
            intervalMs: 1000,
            maxBackoffMs: 5000,
            firstDelayMs: 100,
            resumeDelayMs: 50,
            tick,
            onError,
        });

    beforeEach(() => {
        jest.useFakeTimers();
        tick.mockReset().mockResolvedValue("continue");
        onError.mockReset();
    });
    afterEach(() => {
        jest.clearAllTimers();
        jest.useRealTimers();
        appStateListeners.length = 0;
    });

    it("runs after the first delay, then every interval", async () => {
        const poller = make();
        poller.start();
        await jest.advanceTimersByTimeAsync(99);
        expect(tick).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(tick).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(1000);
        expect(tick).toHaveBeenCalledTimes(2);
        poller.stop();
    });

    it("backs off exponentially on errors, caps the delay and resets after a success", async () => {
        tick.mockRejectedValue(new Error("offline"));
        const poller = make();
        poller.start();
        await jest.advanceTimersByTimeAsync(100); // fails -> 2 s
        await jest.advanceTimersByTimeAsync(2000); // fails -> 4 s
        expect(tick).toHaveBeenCalledTimes(2);
        await jest.advanceTimersByTimeAsync(4000); // fails -> 8 s capped to 5 s
        expect(tick).toHaveBeenCalledTimes(3);
        await jest.advanceTimersByTimeAsync(5000);
        expect(tick).toHaveBeenCalledTimes(4);
        expect(onError).toHaveBeenCalledTimes(4);

        tick.mockResolvedValue("continue");
        await jest.advanceTimersByTimeAsync(5000); // succeeds -> back to 1 s
        await jest.advanceTimersByTimeAsync(1000);
        expect(tick).toHaveBeenCalledTimes(6);
        poller.stop();
    });

    it("stops when a tick reports done", async () => {
        tick.mockResolvedValue("done");
        const poller = make();
        poller.start();
        await jest.advanceTimersByTimeAsync(100);
        expect(poller.running).toBe(false);
        await jest.advanceTimersByTimeAsync(60_000);
        expect(tick).toHaveBeenCalledTimes(1);
        expect(appStateListeners).toHaveLength(0);
    });

    it("pauses in the background and runs soon after returning to the foreground", async () => {
        const poller = make();
        poller.start();
        await jest.advanceTimersByTimeAsync(100);
        setAppState("background");
        await jest.advanceTimersByTimeAsync(60_000);
        expect(tick).toHaveBeenCalledTimes(1);
        setAppState("active");
        await jest.advanceTimersByTimeAsync(50);
        expect(tick).toHaveBeenCalledTimes(2);
        poller.stop();
    });

    it("poke runs a tick right away", async () => {
        const poller = make();
        poller.start();
        await jest.advanceTimersByTimeAsync(100);
        poller.poke();
        await jest.advanceTimersByTimeAsync(0);
        expect(tick).toHaveBeenCalledTimes(2);
        poller.stop();
    });

    it("never overlaps ticks and ignores the result of a tick that outlived stop()", async () => {
        const slow = deferred<PollOutcome>();
        tick.mockReturnValueOnce(slow.promise);
        const poller = make();
        poller.start();
        await jest.advanceTimersByTimeAsync(100);
        poller.poke(); // in flight: no second tick
        setAppState("active");
        await jest.advanceTimersByTimeAsync(5000);
        expect(tick).toHaveBeenCalledTimes(1);

        poller.stop();
        slow.resolve("continue");
        await jest.advanceTimersByTimeAsync(60_000);
        expect(tick).toHaveBeenCalledTimes(1);
    });

    it("aborts a tick in flight when stopped or sent to the background", async () => {
        tick.mockImplementation(
            (signal) =>
                new Promise((resolve) => {
                    signal.addEventListener("abort", () => resolve("continue"));
                })
        );
        const poller = make();
        poller.start();
        await jest.advanceTimersByTimeAsync(100);
        setAppState("background");
        expect(tick.mock.lastCall?.[0].aborted).toBe(true);
        setAppState("active");
        await jest.advanceTimersByTimeAsync(1000);
        expect(tick).toHaveBeenCalledTimes(2);
        expect(tick.mock.lastCall?.[0].aborted).toBe(false);
        poller.stop();
        expect(tick.mock.lastCall?.[0].aborted).toBe(true);
    });

    it("keeps exactly one loop when restarted while a tick is in flight", async () => {
        const slow = deferred<PollOutcome>();
        tick.mockReturnValueOnce(slow.promise);
        const poller = make();
        poller.start();
        await jest.advanceTimersByTimeAsync(100);
        poller.stop();
        poller.start();
        slow.resolve("done"); // stale: must neither stop the new loop nor start a second one
        await jest.advanceTimersByTimeAsync(100);
        expect(tick).toHaveBeenCalledTimes(2);
        await jest.advanceTimersByTimeAsync(1000);
        expect(tick).toHaveBeenCalledTimes(3);
        poller.stop();
    });

    it("start is idempotent and does not run while starting in the background", async () => {
        // The React Native Jest preset replaces currentState with a mock; set it for this test.
        const original = Object.getOwnPropertyDescriptor(AppState, "currentState");
        Object.defineProperty(AppState, "currentState", {
            value: "background",
            configurable: true,
        });
        const poller = make();
        poller.start();
        poller.start();
        await jest.advanceTimersByTimeAsync(10_000);
        expect(tick).not.toHaveBeenCalled();
        if (original) Object.defineProperty(AppState, "currentState", original);
        setAppState("active");
        await jest.advanceTimersByTimeAsync(50);
        expect(tick).toHaveBeenCalledTimes(1);
        expect(appStateListeners).toHaveLength(1);
        poller.stop();
    });
});
