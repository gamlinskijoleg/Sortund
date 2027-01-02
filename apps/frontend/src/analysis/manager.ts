import { create } from "zustand";
import { File } from "expo-file-system";
import { ApiError, NetworkError, hasSession } from "../api/client";
import { analysisApi, type Job, type Usage } from "../api/endpoints";
import { getTrack, getTracksByStatus, resetAnalysisStatus, updateTrack } from "../data/db";
import { applyAnalysisResult } from "../data/library";
import { refreshTracks } from "../data/music";
import type { MusicTrack } from "../data/types";
import { t, type TranslationKey } from "../i18n";
import { FragmentError, createFragment } from "./fragment-io";
import { artworkDirectory } from "@/utils/file-utils";
import { log } from "@/utils/logger";
import { createPoller, type PollOutcome } from "@/utils/poller";

const RECONNECT_DELAY_MS = 1000;
const RECONNECT_MAX_BACKOFF_MS = 60_000;
const UPLOAD_CONCURRENCY = 2;
/** The server answers at most 200 job ids per request. */
const JOBS_PER_REQUEST = 100;
const ARTWORK_TIMEOUT_MS = 30_000;

/** Why the last batch stopped early; shown above the track list. */
export type StopReason = "limit" | "network";

interface AnalysisState {
    usage: Usage | null;
    activeModelVersion: string | null;
    stopReason: StopReason | null;
    refreshUsage: () => Promise<void>;
}

export const useAnalysisStore = create<AnalysisState>((set) => ({
    usage: null,
    activeModelVersion: null,
    stopReason: null,
    refreshUsage: async () => {
        if (!hasSession()) return;
        try {
            const [usage, model] = await Promise.all([analysisApi.usage(), analysisApi.model()]);
            set({ usage, activeModelVersion: model.version });
        } catch (error) {
            log.warn("Usage refresh failed", error);
        }
    },
}));

/** Message stored with a track whose upload failed (the UI shows it as is). */
export function uploadErrorKey(error: unknown): TranslationKey {
    if (error instanceof FragmentError) {
        if (error.reason === "missing") return "ai.error.fileMissing";
        if (error.reason === "tooLarge") return "ai.error.tooLarge";
        return "ai.error.unsupported";
    }
    if (error instanceof ApiError && error.status === 413) return "ai.error.tooLarge";
    return "ai.error.upload";
}

/** Why an error ends the whole batch, or null when only this track failed. */
function stopReasonOf(error: unknown): StopReason | null {
    if (error instanceof ApiError && error.code === "LIMIT_EXCEEDED") return "limit";
    if (error instanceof NetworkError) return "network";
    return null;
}

/** The local status of a track whose job the server has just accepted. */
const statusOf = (job: Job) => (job.status === "processing" ? "processing" : "queued");

/** Tracks shown as "queued" whose fragment is not uploaded yet. Lost when the app is closed. */
const awaitingUpload = new Set<string>();

const ids = (tracks: MusicTrack[]) => tracks.map((t) => t.assetId);

function reloadTracks(tracks: MusicTrack[]) {
    if (tracks.length > 0) refreshTracks(ids(tracks));
}

/** Puts back the status a track had before its analysis was requested. */
function restorePreviousStatus(tracks: MusicTrack[]) {
    resetAnalysisStatus(
        tracks.filter((t) => t.isAnalyzed).map((t) => t.assetId),
        "done"
    );
    resetAnalysisStatus(
        tracks.filter((t) => !t.isAnalyzed).map((t) => t.assetId),
        "none"
    );
}

type UploadOutcome = "ok" | "failed" | StopReason | "signedOut";

async function uploadOne(track: MusicTrack, force: boolean): Promise<UploadOutcome> {
    if (!hasSession()) return "signedOut";
    let fragment: Awaited<ReturnType<typeof createFragment>> | null = null;
    try {
        fragment = await createFragment(track);
        const job = await analysisApi.enqueue(
            fragment.uri,
            track.assetId,
            fragment.filename,
            force,
            { artist: track.artist, title: track.title }
        );
        updateTrack(track.assetId, {
            analysisStatus: statusOf(job),
            analysisJobId: job.id,
            analysisError: undefined,
        });
        followJobs();
        const early = earlyJobs.get(track.assetId);
        if (early?.id === job.id) void receiveJob(early);
        return "ok";
    } catch (error) {
        const stop = stopReasonOf(error);
        if (stop) return stop;
        // A 401 after the refresh token was rejected: the session ended during the upload.
        if (!hasSession()) return "signedOut";
        log.warn(`Upload of ${track.assetId} for analysis failed`, error);
        updateTrack(track.assetId, {
            analysisStatus: "failed",
            analysisError: t(uploadErrorKey(error)),
        });
        return "failed";
    } finally {
        earlyJobs.delete(track.assetId);
        fragment?.cleanup();
    }
}

/**
 * Sends tracks for analysis. Each track is marked "queued" immediately; uploads run with
 * limited concurrency. The batch stops at the monthly limit, when the server cannot be
 * reached or when the session ends; tracks not sent by then get their previous status back.
 */
export async function analyzeTracks(tracks: MusicTrack[], options: { force?: boolean } = {}) {
    // A second tap while the same tracks are still being uploaded must not send them twice.
    const batch = tracks.filter((t) => !awaitingUpload.has(t.assetId));
    if (batch.length === 0) return;
    useAnalysisStore.setState({ stopReason: null });
    for (const t of batch) awaitingUpload.add(t.assetId);
    // Also forgets the previous job, so its old result cannot be applied meanwhile.
    resetAnalysisStatus(ids(batch), "queued");
    reloadTracks(batch);

    const notSent = [...batch];
    // A holder, not a `let`: TypeScript would keep the `null` narrowing past the awaited uploads.
    const stop: { by: StopReason | "signedOut" | null } = { by: null };
    const uploadUntilStopped = async () => {
        while (!stop.by) {
            const track = notSent.shift();
            if (!track) return;
            const outcome = await uploadOne(track, !!options.force);
            awaitingUpload.delete(track.assetId);
            if (outcome !== "ok" && outcome !== "failed") {
                stop.by ??= outcome;
                restorePreviousStatus([track]);
            }
            reloadTracks([track]);
        }
    };
    await Promise.all(Array.from({ length: UPLOAD_CONCURRENCY }, uploadUntilStopped));

    for (const t of notSent) awaitingUpload.delete(t.assetId);
    restorePreviousStatus(notSent);
    reloadTracks(notSent);
    if (stop.by !== "signedOut") useAnalysisStore.setState({ stopReason: stop.by });
    void useAnalysisStore.getState().refreshUsage();
    closeStreamWhenIdle();
}

/** Retries failed tracks: server-side retry when the fragment is still stored, re-upload otherwise. */
export async function retryFailed(tracks: MusicTrack[]) {
    useAnalysisStore.setState({ stopReason: null });
    const reupload: MusicTrack[] = [];
    for (const track of tracks) {
        if (!track.analysisJobId) {
            reupload.push(track);
            continue;
        }
        try {
            const job = await analysisApi.retry(track.analysisJobId);
            updateTrack(track.assetId, { analysisStatus: statusOf(job), analysisError: undefined });
        } catch (error) {
            const stop = stopReasonOf(error);
            if (stop) {
                // Uploading the fragments again would fail the same way.
                useAnalysisStore.setState({ stopReason: stop });
                reloadTracks(tracks);
                followJobs();
                return;
            }
            // 410: the server no longer stores the fragment; 404/400: the job is gone or not failed.
            reupload.push(track);
        }
    }
    reloadTracks(tracks);
    if (reupload.length) await analyzeTracks(reupload);
    else followJobs();
}

async function downloadArtwork(url: string, assetId: string): Promise<string | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ARTWORK_TIMEOUT_MS);
    try {
        // The URI is stored in SQLite, so the file goes to persistent storage (not the cache).
        const ext = /\.(png|webp)/i.exec(url)?.[1]?.toLowerCase() ?? "jpg";
        const target = new File(artworkDirectory(), `art_${assetId}_${Date.now()}.${ext}`);
        const file = await File.downloadFileAsync(url, target, { signal: controller.signal });
        return file.uri;
    } catch (error) {
        log.warn("Artwork download failed", error);
        return null;
    } finally {
        clearTimeout(timer);
    }
}

function markJobFailed(assetId: string, detail: unknown) {
    // The server's text is technical and English; the details stay in the log and the admin panel.
    log.warn(`Analysis of ${assetId} failed`, detail);
    updateTrack(assetId, { analysisStatus: "failed", analysisError: t("ai.error.server") });
}

/** Jobs whose first stage is already applied: the next event only brings the themes. */
const appliedInPart = new Set<string>();

async function handleJob(job: Job) {
    const track = getTrack(job.trackId);
    if (!track || track.analysisJobId !== job.id) return;

    if (job.result && (job.status === "done" || job.status === "processing")) {
        const partial = job.status === "processing";
        const repeated = appliedInPart.has(job.id);
        if (partial && repeated) return;
        const url = repeated ? null : job.result.artwork;
        const artwork = url?.startsWith("http") ? await downloadArtwork(url, track.assetId) : null;
        // The user may have edited the track or started another analysis during the download.
        const current = getTrack(job.trackId);
        if (!current || current.analysisJobId !== job.id) return;
        applyAnalysisResult(current, job.result, {
            fingerprint: job.fingerprint,
            modelVersion: job.modelVersion,
            artwork,
            partial,
        });
        if (partial) appliedInPart.add(job.id);
        else appliedInPart.delete(job.id);
    } else if (job.status === "failed" || job.status === "done") {
        markJobFailed(track.assetId, job.error ?? "finished without a result");
    } else if (job.status !== track.analysisStatus) {
        updateTrack(track.assetId, { analysisStatus: job.status });
    }
}

/** Jobs that changed before the answer to their upload arrived, by track. */
const earlyJobs = new Map<string, Job>();

/** Jobs are applied one at a time, so an older state never overwrites a newer one. */
let applying: Promise<void> = Promise.resolve();

function receiveJob(job: Job): Promise<void> {
    if (awaitingUpload.has(job.trackId) && getTrack(job.trackId)?.analysisJobId !== job.id) {
        earlyJobs.set(job.trackId, job);
        return applying;
    }
    applying = applying
        .then(() => handleJob(job))
        // e.g. a cached result in an old format: this track fails, the others go on.
        .catch((error: unknown) => markJobFailed(job.trackId, error))
        .then(() => {
            refreshTracks([job.trackId]);
            closeStreamWhenIdle();
        })
        // A rejected chain would skip every later job.
        .catch((error: unknown) => log.error(`Job ${job.id} was not applied`, error));
    return applying;
}

const hasJob = (t: MusicTrack): t is MusicTrack & { analysisJobId: string } => !!t.analysisJobId;

const pendingTracks = () => getTracksByStatus(["queued", "processing"]);

/** Applies what changed while no stream was open. */
async function catchUp() {
    const withJob = pendingTracks().filter(hasJob);
    for (let i = 0; i < withJob.length; i += JOBS_PER_REQUEST) {
        const chunk = withJob.slice(i, i + JOBS_PER_REQUEST);
        const jobs = await analysisApi.jobs(chunk.map((t) => t.analysisJobId));
        // Jobs the server does not return do not exist for this account (e.g. they were sent
        // while another account was signed in): the tracks can be analysed again.
        const known = new Set(jobs.map((j) => j.id));
        const unknown = chunk.filter((t) => !known.has(t.analysisJobId));
        restorePreviousStatus(unknown);
        reloadTracks(unknown);
        // Jobs still in the queue have nothing to apply.
        await Promise.all(jobs.filter((j) => j.status !== "queued").map(receiveJob));
    }
    closeStreamWhenIdle();
}

let closeStream: (() => void) | null = null;

/** The stream is open only while the server works for this phone. */
function closeStreamWhenIdle() {
    if (awaitingUpload.size === 0 && !pendingTracks().some(hasJob)) closeStream?.();
}

/** Receives job changes from the server until nothing is pending ("done") or the stream ends. */
async function followPendingJobs(signal: AbortSignal): Promise<PollOutcome> {
    if (!hasSession()) return "done";
    // Queued, but neither uploaded nor being uploaded: the app was closed during a batch.
    const interrupted = pendingTracks().filter(
        (t) => !t.analysisJobId && !awaitingUpload.has(t.assetId)
    );
    restorePreviousStatus(interrupted);
    reloadTracks(interrupted);

    if (pendingTracks().some(hasJob)) {
        const stream = new AbortController();
        closeStream = () => stream.abort();
        signal.addEventListener("abort", closeStream);
        try {
            await analysisApi.jobEvents(stream.signal, {
                onOpen: catchUp,
                onJob: (job) => void receiveJob(job),
            });
        } catch (error) {
            // Closed on purpose while it was still opening.
            if (!stream.signal.aborted) throw error;
        } finally {
            closeStream = null;
        }
        await applying;
        if (!hasSession()) return "done";
        if (pendingTracks().some(hasJob)) return "continue";
    }
    void useAnalysisStore.getState().refreshUsage();
    return "done";
}

/** Keeps the event stream open while jobs are pending; errors back off up to 60 s. */
const jobFollower = createPoller({
    intervalMs: RECONNECT_DELAY_MS,
    maxBackoffMs: RECONNECT_MAX_BACKOFF_MS,
    firstDelayMs: 0,
    resumeDelayMs: 500,
    tick: followPendingJobs,
    onError: (error) => log.warn("Job event stream failed", error),
});

/** Follows the pending jobs until they finish or the session ends; safe to call repeatedly. */
export function followJobs() {
    if (hasSession()) jobFollower.start();
}

export function stopFollowingJobs() {
    jobFollower.stop();
}

/** Reconnects right away instead of waiting for the next attempt (e.g. a push said jobs are finished). */
export function followJobsNow() {
    followJobs();
    jobFollower.poke();
}
