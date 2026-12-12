export const ANALYSIS_STATUSES = ["none", "queued", "processing", "done", "failed"] as const;
export type AnalysisStatus = (typeof ANALYSIS_STATUSES)[number];

export const TAG_CATEGORIES = [
    "genre",
    "style",
    "mood",
    "instrument",
    "vocal",
    "language",
    "theme",
    "user",
] as const;
export type TagCategory = (typeof TAG_CATEGORIES)[number];

export type TagDetail = {
    label: string;
    category: TagCategory;
    confidence: number;
};

/** Fields the user can edit manually; listed in `userEdited` so automatic analysis never overwrites them. */
export const EDITABLE_FIELDS = ["title", "artist", "album", "year", "genre", "mood"] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];

export type MusicTrack = {
    assetId: string;
    sourceUri: string;
    filename?: string;
    title: string;
    artist: string;
    color: string;
    /** Duration in milliseconds. */
    duration: number;
    album?: string;
    artwork?: string;
    genre?: string;
    /** Release date as text (usually the year). */
    date?: string;
    year?: number;
    rating?: number;
    analysis_source?: string;
    /** Effective tag labels: AI tags minus removed ones plus the user's own tags. */
    tags?: string[];
    isAnalyzed?: boolean;
    modificationTime?: number;

    addedAt?: number;
    fingerprint?: string;
    bpm?: number;
    musicalKey?: string;
    mood?: string;
    language?: string;
    themes?: string[];
    instruments?: string[];
    vocal?: string;
    tagDetails?: TagDetail[];
    analysisStatus?: AnalysisStatus;
    analysisJobId?: string;
    analysisError?: string;
    modelVersion?: string;

    userEdited?: EditableField[];
    userTags?: string[];
    removedTags?: string[];
    isFavourite?: boolean;
    /** Last manual change (edits, tags, favourite) — used for "last write wins" sync. */
    userUpdatedAt?: number;
    /** Signature of the audio data; equal values mean identical files (see library/duplicates.ts). */
    contentHash?: string;
    /** "lrclib" — published lyrics; "whisper" — transcript of the analysed fragment only. */
    lyricsSource?: string;
    /**
     * Set by the scan when the file name could not be split with confidence; stored in SQLite
     * only (not in the in-memory library) until the online check answers.
     */
    nameLookup?: {
        query: string;
        artist?: string;
        title?: string;
        fromSeries?: boolean;
        isCover?: boolean;
    };
};

/**
 * Fields that can be written to a stored track. The lyrics are stored too, but they are not part of
 * `MusicTrack`: the in-memory library leaves them out (see `getLyrics` in db.ts).
 */
export type TrackChanges = Partial<MusicTrack> & { lyrics?: string; syncedLyrics?: string };

export const SORT_KEYS = ["title", "artist", "year", "addedAt", "bpm"] as const;
export type SortKey = (typeof SORT_KEYS)[number];
export const SORT_DIRS = ["asc", "desc"] as const;
export type SortDir = (typeof SORT_DIRS)[number];

export type Playlist = {
    id: string;
    name: string;
    isSmart: boolean;
    rules?: SmartRules;
    sortBy?: SortKey;
    sortDir?: SortDir;
    limitCount?: number;
    trackIds: string[];
    createdAt: number;
    updatedAt: number;
    deleted?: boolean;
    /** Custom cover picked by the user (file URI); local only, the mosaic is shown without it. */
    coverUri?: string;
};

export const SMART_FIELDS = [
    "genre",
    "mood",
    "language",
    "theme",
    "year",
    "bpm",
    "key",
    "tag",
    "artist",
    "favourite",
] as const;
export type SmartField = (typeof SMART_FIELDS)[number];

export const SMART_OPS = ["is", "isNot", "contains", "gte", "lte", "between"] as const;
export type SmartOp = (typeof SMART_OPS)[number];

export type SmartCondition = {
    field: SmartField;
    op: SmartOp;
    value: string | number | boolean;
    value2?: number;
};

export type SmartGroup = {
    match: "all" | "any";
    conditions: SmartCondition[];
};

/** Groups are combined with `match`; conditions inside a group with the group's own `match`. */
export type SmartRules = {
    match: "all" | "any";
    groups: SmartGroup[];
};
