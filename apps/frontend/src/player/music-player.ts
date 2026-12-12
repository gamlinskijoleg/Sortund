import {
    createAudioPlayer,
    setAudioModeAsync,
    type AudioPlayer,
    type AudioStatus,
} from "expo-audio";
import {
    addListener,
    Command,
    enableMediaControls,
    PlaybackState,
    RatingType,
    updateMetadata,
    updatePlaybackState,
    type MediaControlEvent,
    type MediaMetadata,
} from "expo-media-control";
import { Image } from "react-native";
import appIcon from "../../assets/icon.png";
import { toggleFavourite } from "../data/library";
import { showToast } from "../feedback/feedback-store";
import type { MusicTrack } from "../data/types";
import { t } from "../i18n";
import { artistLabel } from "../library/track-utils";
import { usePlayerStore } from "../store/usePlayerStore";
import { log } from "@/utils/logger";
import { isRecord } from "../utils/guards";
import { onPlaybackStatus, restartSession } from "./listening-tracker";

/**
 * How often the player reports progress (progress bars, lyrics, listening history). Every report
 * wakes the JS thread, also in the background, so it is no more often than the UI needs: the
 * time labels show whole seconds.
 */
const STATUS_INTERVAL_MS = 500;
/** A position this far from where the notification expects it means the user seeked. */
const SEEK_TOLERANCE_S = 1;

/** Notification cover for tracks without one. */
const fallbackArtworkUri = Image.resolveAssetSource(appIcon)?.uri;

let sessionConfigured = false;

/** Background playback and the media notification; retried with the next track if it failed. */
async function configureSession() {
    if (sessionConfigured) return;
    try {
        await setAudioModeAsync({
            playsInSilentMode: true,
            shouldPlayInBackground: true,
            // Exclusive, non-transient focus: another music app stops and does not resume
            // by itself when we pause ("doNotMix" is transient focus since SDK 58).
            interruptionMode: "doNotMixPersistent",
            shouldRouteThroughEarpiece: false,
        });
        await enableMediaControls({
            capabilities: [
                Command.PLAY,
                Command.PAUSE,
                Command.NEXT_TRACK,
                Command.PREVIOUS_TRACK,
                Command.SEEK,
                // The heart button (Android); it appears with the heart rating in the metadata.
                Command.SET_RATING,
            ],
            compactCapabilities: [Command.PREVIOUS_TRACK, Command.PLAY, Command.NEXT_TRACK],
        });
        sessionConfigured = true;
    } catch (error) {
        log.warn("Player: failed to configure the audio session", error);
    }
}

/** What the notification was last told. It extrapolates the position itself while playing. */
let reported: { state: PlaybackState; position: number; rate: number; at: number } | null = null;

/** Error of the current source already shown to the user (ExoPlayer repeats it in later updates). */
let reportedError: string | null = null;

/** Updates the notification on play/pause/buffering, rate changes and seeks — not on every tick. */
function reportPlaybackState(status: AudioStatus) {
    const state = status.isBuffering
        ? PlaybackState.BUFFERING
        : status.playing
          ? PlaybackState.PLAYING
          : PlaybackState.PAUSED;
    const now = Date.now();
    if (reported && reported.state === state && reported.rate === status.playbackRate) {
        const advanced =
            state === PlaybackState.PLAYING ? ((now - reported.at) / 1000) * reported.rate : 0;
        if (Math.abs(status.currentTime - (reported.position + advanced)) < SEEK_TOLERANCE_S) {
            return;
        }
    }
    reported = { state, position: status.currentTime, rate: status.playbackRate, at: now };
    updatePlaybackState(state, status.currentTime, status.playbackRate).catch((error) => {
        log.warn("Player: failed to update the notification state", error);
    });
}

function playTrack(player: AudioPlayer, track: MusicTrack) {
    void configureSession(); // no-op once it succeeded
    restartSession(); // every play request is a new listen, also of the same track
    reported = null;
    reportedError = null;
    try {
        // Scanned URIs are already encoded; rows from very old versions may hold raw paths.
        const uri = track.sourceUri.includes("%") ? track.sourceUri : encodeURI(track.sourceUri);
        // ExoPlayer starts as soon as the new source is prepared; no delay is needed.
        player.replace({ uri });
        player.play();
    } catch (error) {
        log.error("Player: failed to start the track", error);
        showToast(t("player.playbackFailed"), "error");
        return;
    }

    // Sent after play(): the notification must not delay the audio.
    sendMetadata(track, 0);
}

/** What the notification, the lock screen and the system player show for `track`. */
function notificationMetadata(track: MusicTrack, elapsedTime: number): MediaMetadata {
    // Covers are files (extracted at scan time, downloaded after analysis). Databases of very
    // old versions may still hold inline `data:` images, too large to hand to the system.
    const artwork =
        track.artwork && !track.artwork.startsWith("data:") ? track.artwork : fallbackArtworkUri;
    return {
        title: track.title,
        artist: artistLabel(track, t),
        album: track.album ?? "",
        artwork: artwork ? { uri: artwork } : undefined,
        duration: track.duration / 1000,
        elapsedTime,
        // The heart button shows and edits the favourite flag.
        rating: { type: RatingType.HEART, value: !!track.isFavourite },
    };
}

function sendMetadata(track: MusicTrack, elapsedTime: number) {
    updateMetadata(notificationMetadata(track, elapsedTime)).catch((error) => {
        log.warn("Player: failed to update the notification metadata", error);
    });
}

/**
 * The heart in the notification was tapped. The button flips at once; the metadata sent back is
 * the source of truth, so it confirms the change (or the old value when there is no track).
 */
function onHeartTapped(data: unknown) {
    const store = usePlayerStore.getState();
    const track = store.activeTrack;
    const wanted = isRecord(data) && data.type === RatingType.HEART ? data.rating : undefined;
    if (!track || typeof wanted !== "boolean") return;
    const position = store.playerInstance?.currentTime ?? 0;
    // toggleFavourite refreshes the track; the store subscription then sends the new metadata.
    if (wanted !== !!track.isFavourite) toggleFavourite(track.assetId);
    else sendMetadata(track, position);
}

function onStatus(player: AudioPlayer, status: AudioStatus) {
    const store = usePlayerStore.getState();
    if (!store.activeTrack) return; // nothing was started yet
    if (status.error && status.error !== reportedError) {
        reportedError = status.error;
        log.warn("Player: playback error", status.error);
        showToast(t("player.playbackFailed"), "error");
    }
    reportPlaybackState(status);
    onPlaybackStatus(store.activeTrack.assetId, status.currentTime, status.playing);
    if (!status.didJustFinish) return;

    restartSession(); // the next pass, even of the same track, is a new listen
    const action = store.handleTrackFinished();
    if (action === "replay") {
        player
            .seekTo(0)
            .then(() => player.play())
            .catch((error) => log.warn("Player: replay failed", error));
    } else if (action === "stop") {
        // A finished player ignores play() until it seeks, so rewind now: Play in the app,
        // the notification or on a headset then starts the last track again.
        player.pause();
        player.seekTo(0).catch((error) => log.warn("Player: rewind failed", error));
    }
}

/** Buttons of the notification, the lock screen and headsets. */
function onMediaCommand(event: MediaControlEvent) {
    const store = usePlayerStore.getState();
    const player = store.playerInstance;
    switch (event.command) {
        case Command.NEXT_TRACK:
            store.playNext();
            break;
        case Command.PREVIOUS_TRACK:
            previousTrack();
            break;
        case Command.PLAY:
            player?.play();
            break;
        case Command.PAUSE:
            player?.pause();
            break;
        case Command.SEEK: {
            const data: unknown = event.data;
            const position = isRecord(data) ? data.position : undefined;
            if (player && typeof position === "number") {
                player.seekTo(position).catch((error) => log.warn("Player: seek failed", error));
            }
            break;
        }
        case Command.SET_RATING:
            onHeartTapped(event.data);
            break;
    }
}

/** "Previous" in the player and the notification: restarts a track that has played a while. */
export function previousTrack() {
    const store = usePlayerStore.getState();
    store.playPrevious(store.playerInstance?.currentTime ?? 0);
}

/** Play/pause button of the mini player and the full player. */
export function togglePlayback() {
    const player = usePlayerStore.getState().playerInstance;
    if (!player) return;
    try {
        if (player.playing) player.pause();
        else player.play();
    } catch (error) {
        log.warn("Player: failed to toggle playback", error);
    }
}

/** Creates the app-wide player once and connects it to the store, the notification and the history. */
export function initPlayer() {
    if (usePlayerStore.getState().playerInstance) return;
    // No source until a track is chosen (an empty URI would report an error at start-up).
    const player = createAudioPlayer(null, { updateInterval: STATUS_INTERVAL_MS });
    usePlayerStore.getState().setPlayerInstance(player);
    void configureSession();
    player.addListener("playbackStatusUpdate", (status) => onStatus(player, status));
    addListener(onMediaCommand);

    // Every play request starts the active track from the beginning — also re-selecting the
    // current track, repeat "all" in a one-track queue and "previous" there. Edits of track
    // data (re-scan, shuffle) change `activeTrack` without a request and do not interrupt it.
    usePlayerStore.subscribe((state, prev) => {
        if (state.playRequest !== prev.playRequest && state.activeTrack) {
            playTrack(player, state.activeTrack);
            return;
        }
        // Favourite changed (in the app or from the notification's heart): refresh the heart
        // without moving the notification's position.
        const track = state.activeTrack;
        if (
            track &&
            prev.activeTrack?.assetId === track.assetId &&
            !!prev.activeTrack.isFavourite !== !!track.isFavourite
        ) {
            sendMetadata(track, player.currentTime);
        }
    });
}
