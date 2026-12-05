import type { MusicTrack } from "../data/types";
import { usePlayerStore } from "../store/usePlayerStore";

/**
 * Replaces the queue with `tracks` and starts playback.
 * `shuffle`: true for "Shuffle" buttons, false for "Play" buttons (play in order);
 * omitted for a tap on a track, which keeps the shuffle mode the user chose in the player.
 */
export function playQueue(tracks: MusicTrack[], index: number, shuffle?: boolean) {
    if (tracks.length === 0) return;
    const store = usePlayerStore.getState();
    // setQueue rebuilds the shuffled/original queues, so only the flag has to change here.
    if (shuffle !== undefined && store.shuffle !== shuffle) usePlayerStore.setState({ shuffle });
    store.setQueue(tracks, shuffle ? Math.floor(Math.random() * tracks.length) : index);
}
