import { insertListen, updateListenDuration } from "../data/db";

/**
 * Minimum listened time for a play to be recorded. The listen is also saved every time this
 * much more was heard, so a killed app loses at most a few seconds of history.
 */
const MIN_LISTEN_MS = 5000;
/** A jump larger than this between two status updates is a seek, not listening. */
const MAX_TICK_MS = 2000;

type Session = { assetId: string; startedAt: number; listenedMs: number; rowId: number | null };

let session: Session | null = null;
let lastPosition: number | null = null;

function flush() {
    if (!session || session.listenedMs < MIN_LISTEN_MS) return;
    try {
        if (session.rowId === null) {
            session.rowId = insertListen(session.assetId, session.startedAt, session.listenedMs);
        } else {
            updateListenDuration(session.rowId, session.listenedMs);
        }
    } catch {
        // statistics must never break playback
    }
}

/**
 * Accumulates real listening time per track (REQ 62) from player status updates:
 * only forward progress while playing is counted, seeks are ignored.
 */
export function onPlaybackStatus(assetId: string, positionSec: number, playing: boolean) {
    if (!session || session.assetId !== assetId) {
        flush();
        session = { assetId, startedAt: Date.now(), listenedMs: 0, rowId: null };
        lastPosition = positionSec;
        return;
    }
    const deltaMs = lastPosition === null ? 0 : (positionSec - lastPosition) * 1000;
    lastPosition = positionSec;
    if (playing && deltaMs > 0 && deltaMs <= MAX_TICK_MS) {
        // The listen starts with the first audible second, not when the track was loaded.
        if (session.listenedMs === 0) session.startedAt = Date.now() - deltaMs;
        const before = session.listenedMs;
        session.listenedMs += deltaMs;
        if (Math.floor(before / MIN_LISTEN_MS) !== Math.floor(session.listenedMs / MIN_LISTEN_MS)) {
            flush();
        }
    }
    if (!playing) flush();
}

/** Ends the current listen: the next status update starts a new one, even of the same track. */
export function restartSession() {
    flush();
    session = null;
    lastPosition = null;
}
