import { AppState, type AppStateStatus } from "react-native";

/** What a tick reports: keep going, or stop because the work is finished. */
export type PollOutcome = "continue" | "done";

export type PollerOptions = {
    /** Delay between ticks that succeeded. */
    intervalMs: number;
    /** Cap of the exponential backoff (interval · 2^failures) after ticks that threw. */
    maxBackoffMs: number;
    /** Delay of the first tick after start(). */
    firstDelayMs: number;
    /** Delay of the tick after the app returns to the foreground. */
    resumeDelayMs: number;
    /** `signal` aborts when the poller stops or the app goes to the background. */
    tick: (signal: AbortSignal) => Promise<PollOutcome>;
    onError?: (error: unknown) => void;
};

export type Poller = {
    start: () => void;
    stop: () => void;
    /** Runs a tick now (unless one is in flight or the app is in the background). */
    poke: () => void;
    readonly running: boolean;
};

/**
 * Repeats an async task until it reports "done" or stop() is called. Ticks never overlap, failures
 * back off exponentially, nothing runs while the app is in the background, and a tick that is
 * still in flight when the poller is stopped (or restarted) cannot reschedule or stop it.
 */
export function createPoller(options: PollerOptions): Poller {
    let running = false;
    /** Incremented by start() and stop(), so a tick can tell that it outlived its loop. */
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight: AbortController | null = null;
    let failures = 0;
    let background = false;
    let appState: { remove: () => void } | null = null;

    const clearTimer = () => {
        if (timer) clearTimeout(timer);
        timer = null;
    };

    const schedule = (delay: number) => {
        if (!running || background || inFlight) return;
        clearTimer();
        timer = setTimeout(() => void run(), delay);
    };

    const run = async () => {
        timer = null;
        const loop = generation;
        const controller = new AbortController();
        inFlight = controller;
        let outcome: PollOutcome = "continue";
        try {
            outcome = await options.tick(controller.signal);
            failures = 0;
        } catch (error) {
            failures++;
            options.onError?.(error);
        } finally {
            inFlight = null;
        }
        if (loop !== generation) {
            // Restarted while this tick was in flight: the new loop could not schedule until now.
            schedule(options.firstDelayMs);
            return;
        }
        if (outcome === "done") {
            stop();
            return;
        }
        schedule(
            failures === 0
                ? options.intervalMs
                : Math.min(options.intervalMs * 2 ** failures, options.maxBackoffMs)
        );
    };

    const onAppStateChange = (state: AppStateStatus) => {
        if (state === "background") {
            background = true;
            clearTimer();
            inFlight?.abort();
        } else if (state === "active") {
            background = false;
            schedule(options.resumeDelayMs);
        }
    };

    function stop() {
        running = false;
        generation++;
        clearTimer();
        inFlight?.abort();
        appState?.remove();
        appState = null;
    }

    return {
        start: () => {
            if (running) return;
            running = true;
            generation++;
            failures = 0;
            background = AppState.currentState === "background";
            appState = AppState.addEventListener("change", onAppStateChange);
            schedule(options.firstDelayMs);
        },
        stop,
        poke: () => schedule(0),
        get running() {
            return running;
        },
    };
}
