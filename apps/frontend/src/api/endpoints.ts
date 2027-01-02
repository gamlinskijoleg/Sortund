import { z } from "zod";

import { api, listenToEvents, tokenPairSchema, uploadFile } from "./client";

const userProfileSchema = z.object({
    id: z.string(),
    email: z.string(),
    role: z.enum(["user", "admin"]),
    monthlyAnalysisLimit: z.number(),
});
export type UserProfile = z.infer<typeof userProfileSchema>;

const usageSchema = z.object({
    used: z.number(),
    pending: z.number(),
    limit: z.number(),
    remaining: z.number(),
    periodStart: z.string(),
    periodEnd: z.string(),
});
export type Usage = z.infer<typeof usageSchema>;

const jobStatusSchema = z.enum(["queued", "processing", "done", "failed"]);
export type JobStatus = z.infer<typeof jobStatusSchema>;

const labelScoreSchema = z.object({ label: z.string(), confidence: z.number() });
export type LabelScore = z.infer<typeof labelScoreSchema>;

// Results are cached per fingerprint: rows written by older worker versions lack newer fields,
// so everything except the fingerprint falls back to "unknown" instead of rejecting the job.
const optionalText = z.string().nullable().default(null);
const optionalNumber = z.number().nullable().default(null);
/** A list that old rows may lack or store as null. */
const list = <S extends z.ZodType>(item: S) =>
    z
        .array(item)
        .nullish()
        .transform((v) => v ?? []);
const scores = list(labelScoreSchema);

/** Analysis result produced by the AI worker (vectors are not sent to clients). */
export const analysisResultSchema = z.object({
    fingerprint: z.string(),
    model_version: z.string().default(""),
    title: optionalText,
    artist: optionalText,
    album: optionalText,
    artwork: optionalText,
    year: optionalNumber,
    date: optionalText,
    metadata_source: z.string().default(""),
    year_source: optionalText,
    genre: optionalText,
    genre_confidence: optionalNumber,
    mood: optionalText,
    mood_confidence: optionalNumber,
    moods: scores,
    instruments: scores,
    vocal: optionalText,
    vocal_confidence: optionalNumber,
    language: optionalText,
    language_confidence: optionalNumber,
    lyrics: optionalText,
    lyrics_source: optionalText,
    /** LRC with line timestamps. */
    synced_lyrics: optionalText,
    themes: scores,
    bpm: optionalNumber,
    key: optionalText,
    key_confidence: optionalNumber,
    tags: list(z.object({ label: z.string(), category: z.string(), confidence: z.number() })),
});
export type AnalysisResult = z.infer<typeof analysisResultSchema>;

const jobSchema = z.object({
    id: z.string(),
    trackId: z.string(),
    status: jobStatusSchema,
    error: z.string().nullable(),
    fromCache: z.boolean(),
    fingerprint: z.string().nullable(),
    modelVersion: z.string().nullable(),
    result: analysisResultSchema.nullish(),
});
export type Job = z.infer<typeof jobSchema>;

const modelInfoSchema = z.object({ version: z.string(), labels: z.array(z.string()) });
const similarSchema = z.array(z.object({ fingerprint: z.string(), score: z.number() }));
const nameResultsSchema = z.object({
    results: z.array(
        z.object({
            artist: z.string().nullable(),
            title: z.string().nullable(),
            source: z.string().nullable(),
        })
    ),
});
const createdSchema = z.object({ id: z.string() });

const sessionSchema = z.object({
    id: z.string(),
    deviceModel: z.string().nullable(),
    deviceOs: z.string().nullable(),
    deviceType: z.string().nullable(),
    createdAt: z.string(),
    lastUsedAt: z.string(),
    current: z.boolean(),
});
export type DeviceSession = z.infer<typeof sessionSchema>;
const sessionListSchema = z.object({
    manageableFrom: z.string(),
    sessions: z.array(sessionSchema),
});
export type DeviceSessionList = z.infer<typeof sessionListSchema>;

const signIn = (path: string) => (email: string, password: string) =>
    api(path, tokenPairSchema, { method: "POST", body: { email, password }, auth: false });

export const authApi = {
    register: signIn("/auth/register"),
    login: signIn("/auth/login"),
    // Best-effort revocation after local sign-out; pass explicit token so no refresh is attempted.
    logout: (token?: string) =>
        api("/auth/logout", z.unknown(), {
            method: "POST",
            auth: !token,
            token,
            timeoutMs: 10_000,
        }),
    /** Devices signed in to the account, this one first. */
    sessions: () => api("/auth/sessions", sessionListSchema),
    /** Ends another session; 403 with code SESSION_TOO_NEW while this one is under 24 h old. */
    endSession: (id: string) =>
        api(`/auth/sessions/${encodeURIComponent(id)}`, z.unknown(), { method: "DELETE" }),
    /** Ends every session except this one (same 24 h rule). */
    endOtherSessions: () => api("/auth/sessions", z.unknown(), { method: "DELETE" }),
    me: () => api("/users/me", userProfileSchema),
    setPushToken: (token: string | null, accessToken?: string) =>
        api("/users/me/push-token", z.unknown(), {
            method: "PUT",
            body: { token },
            auth: !accessToken,
            token: accessToken,
            timeoutMs: 10_000,
        }),
};

export const analysisApi = {
    /**
     * `name` is the app's cleaned artist and title: the server uses it when the recording is not
     * recognised, instead of parsing the raw file name again.
     */
    enqueue: (
        fragmentUri: string,
        trackId: string,
        filename: string,
        force: boolean,
        name?: { artist: string; title: string }
    ) =>
        uploadFile("/analysis/jobs", jobSchema, fragmentUri, {
            trackId,
            filename,
            force: force ? "true" : "false",
            ...(name?.title ? { title: name.title, artist: name.artist } : {}),
        }),
    // Job ids are server data stored in SQLite: encoded so they can never change the URL.
    jobs: (ids: string[]) =>
        api(`/analysis/jobs?ids=${ids.map(encodeURIComponent).join(",")}`, z.array(jobSchema)),
    /** Calls `onJob` with every job of the account as it changes; see `listenToEvents`. */
    jobEvents: (
        signal: AbortSignal,
        { onOpen, onJob }: { onOpen: () => Promise<void>; onJob: (job: Job) => void }
    ) =>
        listenToEvents("/analysis/events", signal, {
            onOpen,
            onEvent: ({ type, data }) => {
                if (type === "job") onJob(jobSchema.parse(JSON.parse(data)));
            },
        }),
    retry: (id: string) =>
        api(`/analysis/jobs/${encodeURIComponent(id)}/retry`, jobSchema, { method: "POST" }),
    usage: () => api("/analysis/usage", usageSchema),
    model: () => api("/analysis/model", modelInfoSchema),
    similar: (fingerprint: string, candidates: string[], limit = 30) =>
        api("/analysis/similar", similarSchema, {
            method: "POST",
            body: { fingerprint, candidates, limit },
        }),
    /**
     * Online check of messy file names (≤ 100 per call; answers are cached on the server). New
     * names wait for the music catalogues, which the server allows up to 120 s per 50 names.
     */
    names: (items: { query: string; isCover?: boolean; artist?: string; title?: string }[]) =>
        api("/analysis/names", nameResultsSchema, {
            method: "POST",
            body: { items },
            timeoutMs: 120_000,
        }),
};

export const correctionsApi = {
    create: (
        fingerprint: string,
        field: "genre" | "mood",
        oldValue: string | null,
        newValue: string
    ) =>
        api("/corrections", createdSchema, {
            method: "POST",
            body: { fingerprint, field, oldValue, newValue },
        }),
};

const syncDataSchema = z.record(z.string(), z.unknown());
const syncItemSchema = z.object({ key: z.string(), data: syncDataSchema, updatedAt: z.number() });
export type SyncItem = z.infer<typeof syncItemSchema>;
export type SyncPlaylist = {
    id: string;
    data: Record<string, unknown>;
    deleted?: boolean;
    updatedAt: number;
};
const syncResponseSchema = z.object({
    items: z.array(syncItemSchema),
    playlists: z.array(
        z.object({
            id: z.string(),
            data: syncDataSchema,
            deleted: z.boolean(),
            updatedAt: z.number(),
        })
    ),
    serverTime: z.number(),
    accepted: z.object({ items: z.number(), playlists: z.number() }),
});

export const syncApi = {
    /** Everything the server stores for this account. */
    download: () => syncApi.sync([], [], 0),
    /** Uploads changes and returns what changed on the server after `since`. */
    sync: (items: SyncItem[], playlists: SyncPlaylist[], since: number) =>
        api("/sync", syncResponseSchema, {
            method: "POST",
            body: { items, playlists, since },
            timeoutMs: 120_000,
        }),
};
