/**
 * Turns messy file names and tags ("a-ha - Take On Me (Lyrics)", artist "Vibe Music") into a
 * display artist and title. Pure and offline: it runs at scan time, for guests too. Files and
 * their tags are never changed; manual edits and confirmed analysis results take priority.
 *
 * The rules come from a review of a real library of ~1000 downloaded files (see
 * test/fixtures/title-golden.json). The guiding principle: remove only what is known to be
 * noise; anything unrecognised stays, because cutting part of a real title is worse than
 * leaving a stray word. Where artist and title cannot be told apart offline, `needsLookup`
 * asks for an online check (signed-in users only).
 *
 * Note: JavaScript's `\b` only knows ASCII letters, so patterns that must also work for
 * Cyrillic words use the Unicode-aware boundaries `B` and `E` below.
 */

/** Bumped when the rules change: the library is then read again once (data/music.ts). */
export const TITLE_PARSER_VERSION = 1;

export type TrackNameInput = {
    filename?: string;
    tagTitle?: string;
    tagArtist?: string;
    tagAlbum?: string;
};

export type ParsedTrackName = {
    title: string;
    /** Empty when unknown (the UI shows "Unknown artist"). */
    artist: string;
    /** "From <source>" / soundtrack context, or a middle part of "Artist - Album - Title". */
    album?: string;
    /** A year found in the name ("Аеліта (1965)"); used only when the tags have none. */
    year?: number;
    /** Performer of a cover is the artist; the title holds the song. */
    isCover: boolean;
    /** Artist and title could not be told apart with confidence; an online check may help. */
    needsLookup: boolean;
    /**
     * What to send for the online check: the cleaned name, plus the app's own split when the
     * name had a separator (the catalogue may only confirm it or swap the sides).
     */
    lookup?: {
        query: string;
        artist?: string;
        title?: string;
        /** From an anime/game upload: a same-named popular song is likely a different one. */
        fromSeries?: boolean;
    };
};

/** Unicode-aware word boundaries for use inside RegExp sources (with the "u" flag). */
const B = "(?<![\\p{L}\\p{N}])";
const E = "(?![\\p{L}\\p{N}])";
const re = (source: string, flags = "iu") => new RegExp(source, flags);

/** A match and its first three capture groups as text ("" for a group that took no part in it). */
type Groups = [match: string, first: string, second: string, third: string];

function groups(match: RegExpExecArray | null): Groups | null {
    return match && [match[0], match[1] ?? "", match[2] ?? "", match[3] ?? ""];
}

// ── Vocabulary ─────────────────────────────────────────────────────────────

const JUNK_WORDS = [
    "official",
    "oficial",
    "officiel",
    "offcial",
    "unofficial",
    "music",
    "video",
    "vidéo",
    "audio",
    "clip",
    "lyric",
    "lyrics",
    "testo",
    "paroles",
    "lirik",
    "vietsub",
    "sub",
    "subs",
    "subtitles",
    "hd",
    "hq",
    "4k",
    "1080p",
    "720p",
    "upgrade",
    "lossless",
    "visualizer",
    "animated",
    "mood",
    "premiere",
    "прем'єра",
    "премєра",
    "офіційне",
    "офiцiйне",
    "офіційний",
    "відео",
    "вiдео",
    "кліп",
    "анімаційний",
    "mv",
    "pv",
    "amv",
    "kan",
    "rom",
    "eng",
    "romaji",
    "kanromeng",
    "kanromper",
    "kanrom",
    "kanengromaji",
    "jpromeng",
    "color",
    "coded",
    "full",
    "with",
    "w",
    "and",
    "new",
    "explicit",
    "ver",
    "ver.",
    "version",
    "size",
    "tv",
    "edition",
    "lyrics/testo",
    "lyrics/paroles",
    "remastered",
    "remaster",
    "original",
    "swedish",
    "&",
    "+",
    "/",
    "-",
    "–",
    ":",
];
const JUNK_WORD = new Set(JUNK_WORDS);

const LANGUAGE_WORDS = new Set([
    "english",
    "español",
    "espanol",
    "spanish",
    "ukrainian",
    "українська",
    "українською",
    "japanese",
    "jap",
    "french",
    "français",
    "german",
    "deutsch",
    "italian",
    "polish",
    "korean",
    "russian",
    "ukr",
    "ua",
    "eng",
    "en",
    "es",
    "fr",
    "de",
    "it",
    "jp",
]);
const LANGUAGE_VERSION =
    /^(?:english|español|espanol|spanish|ukrainian|japanese|french|german|italian|polish|korean)(?:\s+ver(?:sion|\.)?)?$/i;

const REMASTER = /remaster(?:ed)?/i;
const YEAR = /^(?:1[89]\d\d|20\d\d)$/;

/** Versions that are a different recording: kept, in one spelling. */
const MEANINGFUL_VERSIONS: [RegExp, (inner: string) => string][] = [
    [/^(?:squeaky\s+)?clean(?:\s+version)?$/i, () => "Clean"],
    [/^live(?:\s.*)?$/i, () => "Live"],
    [/^acoustic(?:\s+(?:version|cover))?$/i, () => "Acoustic"],
    [/^sped\s*up$/i, () => "Sped Up"],
    [/^slowed(?:\s*\+\s*reverb)?$/i, (s) => s],
    [/^alt\.?\s*version$/i, () => "Alt. Version"],
    [re(`^(?:demo|демо|демка)$`), () => "Demo"],
    [/^instrumental$/i, () => "Instrumental"],
    [/^extended(?:\s+(?:mix|version))?$/i, () => "Extended"],
    [/^mtv\s+unplugged$/i, () => "MTV Unplugged"],
    [/^.*\sremix$/i, (s) => s],
    [/^.*\s(?:radio\s+)?edit$/i, (s) => s],
    [/^7["”″]?\s*version$/i, () => '7" Version'],
    [/^\.\.\.\s*revisited$/i, (s) => s],
];

/** Versions that say nothing about the recording: dropped. */
const NOISE_VERSION = re(
    "^(?:original(?:\\s+version)?(?:\\s+\\d{4})?|full(?:\\s+(?:version|song|size|ver\\.?))?|long\\s+ver\\.?|tv\\s*size|" +
        "bonus\\s+track|with\\s+guitar\\s+intro|full\\s+english\\s+sub|single(?:,\\s*\\d{4})?|театр\\s+.*|" +
        "\\d{4}\\s+london\\s+clip|.*grand\\s+final.*|.*eurovision.*|(?:원곡|原曲|original\\s*:).*)$"
);

/** Leading 【…】 / [...] that are not an artist. */
const NOT_ARTIST_TAG = re(
    "^(?:mv|pv|amv|official.*|lyrics?.*|.*lyrics?|eng.*|東方|オリジナル楽曲|.*cover企画|k[-\\s]?on!*|hd|hq|ハク。.*|.*amv.*)$"
);

/** Service phrases removed from the end of the name (optionally after " - "). */
const TRAILING_JUNK: RegExp[] = [
    re(
        `(?:\\s+[-–—])?\\s*${B}(?:official\\s+)?(?:hd\\s+|4k\\s+)?(?:music\\s+|lyrics?\\s+|animated\\s+|mood\\s+)?video(?:\\s+(?:hd|4k|w\\s+lyrics))?\\s*$`
    ),
    re(
        `(?:\\s+[-–—])?\\s*${B}official\\s+(?:audio|lyrics?(?:\\s+video)?|music\\s+video|clip|hd\\s+video)\\s*$`
    ),
    re(
        `(?:\\s+[-–—])?\\s*${B}(?:with\\s+)?lyrics?(?:\\s+(?:video|kanromeng|kan/rom/eng|english|romaji|lirik))?\\s*$`
    ),
    re(
        `(?:\\s+[-–—])?\\s*${B}(?:kanromeng|kanromper|kanrom|jpromeng|color\\s+coded(?:\\s+lyrics)?|romaji|1080p|hd|hq|4k|mv|pv|amv|hq\\s+audio|lirik)\\s*$`
    ),
    re(`(?:\\s+[-–—])?\\s*${B}(?:офіційне|офiцiйне)\\s+(?:відео|вiдео)${E}\\s*$`),
    re(`(?:\\s+[-–—])?\\s*${B}анімаційний\\s+кліп${E}\\s*$`),
    re(`(?:\\s+[-–—])?\\s*${B}прем'?є?ра${E}\\s*$`),
    re(`(?:\\s+[-–—])?\\s*${B}(?:unofficial|official)\\s+(?:mood\\s+)?video\\s*$`),
    re(`(?:\\s+[-–—])?\\s*${B}music\\s+video(?:\\s+full\\s+size)?\\s*$`),
    re(`(?:\\s+[-–—])?\\s*${B}(?:full\\s+)?(?:version|ver\\.?)\\s+\\d\\s*$`),
    re(`(?:\\s+[-–—])?\\s*${B}full(?:\\s+song)?\\s*$`),
    re(`\\s+[-–—]\\s+song\\s*$`),
    re(`(?:\\s+[-–—])?\\s*${B}royalty\\s+free\\s+music\\s*$`),
    re(`(?:\\s+[-–—])?\\s*${B}new\\s+version\\s*$`),
    re(`\\s*${B}lyricsat${E}.*$`),
    re(`\\s*(?:tv\\s*アニメ|アニメ).*$`),
    re(`\\s*(?:エンディングテーマ|オープニングテーマ|主題歌).*$`),
    re(`\\s*\\+\\s*$`),
    re(`\\s+${B}official\\s+(?:music\\s+|lyrics?\\s+)?video${E}.*$`),
    re(`\\s+(?:main\\s+title\\s+)?theme\\s+from\\s+.+$`), // "… Main Title Theme from True Detective"
    re(`\\s+\\S+(?:\\s+\\S+)?\\s+\\d+(?:st|nd|rd|th)\\s+(?:opening|ending)(?:\\s+theme)?$`), // "K On! 2nd Ending Theme"
    re(`\\s+${B}прем'?є?ра${E}.*$`),
];

/** Single words that end many uploads ("… unofficial", "… full", "… VER"). */
const TRAILING_WORD = new Set([
    "official",
    "unofficial",
    "lyrics",
    "lyric",
    "video",
    "audio",
    "hd",
    "hq",
    "4k",
    "mv",
    "pv",
    "amv",
    "romaji",
    "kanromeng",
    "1080p",
    "lirik",
    "full",
    "ver",
    "ver.",
    "credits",
    "version",
]);

const SITE_PREFIX = /^\s*(?:x2download|y2meta|x2mate)[._ ]?(?:app|com)?\s*[-_ ]\s*/i;
const BITRATE = /[\s_]*[([]?\s*\d{2,3}\s*_?\s*k(?:bps)?\s*[)\]]?\s*$/i;
const GARBAGE_TAG_TITLE = /youtube.*\bvideo\s*#|#[\w-]{8,}|\b[\w-]+\.(?:com|net|app|ru|org)\b/i;
const EMOJI =
    /[\u{1F000}-\u{1FAFF}\u{2600}-\u{2669}\u{266C}-\u{27BF}\u{2B50}]|\u{FE0F}|\u{FE0E}|[►★☆•●♪♫]{1,3}(?=\s|$|_)|(?<=\s|^|_)[►★☆•●♪♫]{1,3}/gu;
const COVER_WORD = re(
    `${B}(?:ukr\\s+|ua\\s+|ukrainian\\s+)?cover${E}|${B}кавер${E}|歌いました|歌ってみた|${B}utattemita${E}`
);
const OPENING = re(
    `${B}(?:opening|ending|op\\d*|ed\\d*|opopening|insert\\s+song|theme\\s+song|opening\\s+theme)${E}`
);
const OPENING_TAIL = re(
    `${B}(?:opening|ending|op|ed|opopening)\\s*\\d*\\s*(?:full|tv)?\\s*(?:theme)?\\s*(?:song)?\\s+(.*\\p{L}.*)$`
);
const UKRAINIAN_TAIL = re(`\\s+(?:українською|ukrainian|українська)${E}.*$`);
const CHANNEL_SUFFIX = /^(\S+?)(?:MusicOfficial|Official|VEVO|TV)$/;
const SCRIPT_SPLIT = re(
    "^((?:[\\p{Script=Latin}\\p{N}][\\p{Script=Latin}\\p{N}.'!&-]*\\s+){0,2}[\\p{Script=Latin}\\p{N}][\\p{Script=Latin}\\p{N}.'!&-]*)\\s+([\\p{Script=Cyrillic}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Han}].*)$"
);

// ── Helpers ────────────────────────────────────────────────────────────────

const OPEN = "([{【「『（［";
const CLOSE = ")]}】」』）］";
const SEPARATOR = "\uE001";

function squash(s: string): string {
    return s.replace(/\s+/g, " ").trim();
}

const EDGE_TRIM = /^[\s|:,;~_/\\]+/;
const EDGE_DASH_START = /^[-–—]+\s+/;
const EDGE_TRIM_END = /[\s|:,;~_/\\]+$/;
const EDGE_DASH_END = /\s+[-–—]+$/;

/** Trims whitespace, stray punctuation and dangling dashes (" -"), keeping "-Footprints-". */
function trimEnds(s: string): string {
    let out = s;
    for (;;) {
        const next = out.replace(EDGE_TRIM, "").replace(EDGE_DASH_START, "");
        if (next === out) break;
        out = next;
    }
    for (;;) {
        const next = out.replace(EDGE_TRIM_END, "").replace(EDGE_DASH_END, "");
        if (next === out) break;
        out = next;
    }
    return out.trim();
}

function words(s: string): string[] {
    return s.split(/\s+/).filter(Boolean);
}

/** Lower-case letters and digits only: spelling-insensitive comparison of names. */
export function nameKey(s: string): string {
    return s
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, "");
}

function sameName(a: string, b: string): boolean {
    const ka = nameKey(a);
    return ka.length > 0 && ka === nameKey(b);
}

function hasCyrillic(s: string): boolean {
    return /\p{Script=Cyrillic}/u.test(s);
}

function isLatinOnly(s: string): boolean {
    return /\p{L}/u.test(s) && !/[^\p{Script=Latin}\P{L}]/u.test(s);
}

function isJunk(s: string): boolean {
    const ws = words(s.toLowerCase().replace(/[(),/]/g, " "));
    return ws.length > 0 && ws.every((w) => JUNK_WORD.has(w) || LANGUAGE_WORDS.has(w));
}

/** Tag artists that look like a channel or label rather than a performer. */
const CHANNEL_LIKE =
    /(?:vevo|records|music|soundtracks?|lyrics|channel|hype|clouds?(?:\s+rock)?|tracks|collection|harbourage|\d{2,}|eclairs|zone|terminal|guide|remedy|forest|mind|xúc|ngày|vids.*)$/i;

/** The tag artist without "Music"/"Official"/"Band" for loose matching ("Macklemore Music"). */
function tagCore(tagArtist: string): string {
    return nameKey(tagArtist.replace(/\s+(?:music|official|band|tv|records)$/i, ""));
}

/** Artist names in tags of uploaded videos: "Queen Official", "Selena Gomez Topic", "RamJamVEVO". */
export function cleanTagArtist(artist: string | undefined): string {
    if (!artist) return "";
    let a = squash(artist.normalize("NFKC"));
    a = a.replace(/\s+official\s+youtube\s+channel$/i, "");
    a = a.replace(/\s*-?\s*topic$/i, "");
    a = a.replace(/vevo$/i, "");
    a = a.replace(/^official\s+|\s+official$/i, "");
    a = a.replace(/^this\s+is\s+/i, ""); // playlist channels: "This Is Queen"
    a = trimEnds(a);
    // A tag of one symbol or letter is not a name.
    return nameKey(a).length < 2 ? "" : a;
}

type Part = { inner: string; open: string; start: boolean; closed: boolean };

/** Splits out bracketed groups (any style); nested brackets stay inside their parent. */
function extractBrackets(s: string): { text: string; parts: Part[] } {
    const parts: Part[] = [];
    let text = "";
    let depth = 0;
    let buf = "";
    let open = "";
    let startOfText = true;
    for (const ch of s) {
        const o = OPEN.indexOf(ch);
        const c = CLOSE.indexOf(ch);
        if (o >= 0) {
            if (depth === 0) {
                open = ch;
                buf = "";
                startOfText = text.trim() === "";
            } else buf += ch;
            depth++;
            continue;
        }
        if (c >= 0 && depth > 0) {
            depth--;
            if (depth === 0) {
                parts.push({ inner: buf.trim(), open, start: startOfText, closed: true });
                text += ` \uE000${parts.length - 1}\uE000 `;
            } else buf += ch;
            continue;
        }
        if (depth > 0) buf += ch;
        else text += ch;
    }
    if (depth > 0) {
        // Unbalanced (often a name cut off by the downloader): keep it as a part anyway.
        parts.push({ inner: buf.trim(), open, start: startOfText, closed: false });
        text += ` \uE000${parts.length - 1}\uE000 `;
    }
    return { text, parts };
}

type BracketKind =
    | { kind: "drop" }
    | { kind: "keep" }
    | { kind: "version"; label: string }
    | { kind: "feat"; names: string }
    | { kind: "source"; source: string }
    | { kind: "year"; year: number }
    | { kind: "cover"; performer: string }
    | { kind: "coverOf"; original: string };

function classifyBracket(inner: string, title: string): BracketKind {
    const s = squash(inner.replace(/_/g, " "));
    if (!s || !/[\p{L}\p{N}]/u.test(s)) return { kind: "drop" }; // (♪♫), ( )

    const coverBy = groups(/\bcover\s+by\s+@?(.+)$/i.exec(s));
    if (coverBy) return { kind: "cover", performer: trimEnds(coverBy[1]) };

    if (REMASTER.test(s)) return { kind: "drop" };
    if (YEAR.test(s)) return { kind: "year", year: Number(s) };
    if (/^\d$/.test(s)) return { kind: "drop" }; // "Мільйон (1)": a duplicate file's index
    if (NOISE_VERSION.test(s)) return { kind: "drop" };

    const feat = groups(/^(?:feat\.?|ft\.?|featuring|with)\s*(.+)$/i.exec(s));
    if (feat) return isJunk(feat[1]) ? { kind: "drop" } : { kind: "feat", names: feat[1] };

    // "(La Monde cover)": the original artist of a cover.
    const coverOf = groups(re(`^(.+?)\\s+${B}cover${E}$`).exec(s));
    if (coverOf) return { kind: "coverOf", original: trimEnds(coverOf[1]) };

    for (const [pattern, label] of MEANINGFUL_VERSIONS) {
        if (pattern.test(s)) return { kind: "version", label: label(s) };
    }
    // "(Official Video - Clean)": a real version among noise words.
    const rest = words(s.toLowerCase().replace(/[(),/-]/g, " "))
        .filter((w) => !JUNK_WORD.has(w))
        .join(" ");
    if (rest && rest !== s.toLowerCase()) {
        for (const [pattern, label] of MEANINGFUL_VERSIONS) {
            if (pattern.test(rest)) return { kind: "version", label: label(rest) };
        }
    }
    if (LANGUAGE_VERSION.test(s)) {
        // A language alone is a different recording ("She Bangs (English)").
        const word = s.split(/\s+/)[0] ?? s;
        return {
            kind: "version",
            label: word.charAt(0).toUpperCase() + word.slice(1).toLowerCase(),
        };
    }
    const ws = words(s.toLowerCase().replace(/[(),/]/g, " "));
    if (ws.every((w) => JUNK_WORD.has(w) || LANGUAGE_WORDS.has(w) || YEAR.test(w)))
        return { kind: "drop" };

    const from = groups(
        /^(?:.*?\s)?from\s+(?:the\s+(?:series|movie|film|game)\s+)?["“«]?(.+?)["”»]?(?:\s+(?:soundtrack|ost|the\s+album|season\s+\d+))?$/i.exec(
            s
        )
    );
    if (from && !/^theme\s+from\b/i.test(s)) return { kind: "source", source: trimEnds(from[1]) };
    const ost = groups(/^(.+?)\s+(?:ost|soundtrack|original\s+score|anime\s+theme)$/i.exec(s));
    if (ost) return { kind: "source", source: trimEnds(ost[1]) };
    if (/^(?:ost|soundtrack)$/i.test(s)) return { kind: "drop" };

    // Transliteration / translation of a Cyrillic title: "Дівча (Divcha)", "Човен (The Boat)".
    if (hasCyrillic(title) && isLatinOnly(s)) return { kind: "drop" };
    return { kind: "keep" };
}

function stripTrailingJunk(s: string): string {
    let prev = "";
    let out = s;
    while (out !== prev) {
        prev = out;
        for (const pattern of TRAILING_JUNK) out = out.replace(pattern, "");
        const ws = out.split(" ");
        while (ws.length > 1 && TRAILING_WORD.has((ws.at(-1) ?? "").toLowerCase())) ws.pop();
        out = trimEnds(ws.join(" "));
    }
    return out;
}

/** "Artist feat. B" → ["Artist", "B"]; also ft, featuring, " x ", "×", "feat.B". */
function splitFeaturing(artist: string): [string, string | undefined] {
    const m = groups(
        /^(.+?)\s+(?:feat\.?|ft\.?|featuring|x|×)\s*(.+)$/i.exec(artist) ??
            /^(.+?)\s*(?:feat\.|ft\.)\s*(.+)$/i.exec(artist)
    );
    if (!m) return [artist, undefined];
    return [trimEnds(m[1]), trimEnds(m[2])];
}

function withFeat(title: string, featured: string[]): string {
    const names = featured.map(trimEnds).filter(Boolean);
    if (names.length === 0 || /\(feat\./i.test(title)) return title;
    return `${title} (feat. ${names.join(", ")})`;
}

/** Title text: a trailing "feat. X" moves into the "(feat. X)" form. */
function liftTrailingFeat(title: string, featured: string[]): string {
    const m = groups(
        /^(.+?)\s+(?:feat\.?|ft\.?|featuring)\s*(.+)$/i.exec(title) ??
            /^(.+?)\s*feat\.\s*(.+)$/i.exec(title)
    );
    if (!m) return title;
    featured.push(m[2]);
    return trimEnds(m[1]);
}

/**
 * Cover performers are listed first, then the original or the anime it is from:
 * "EiviLam & Oli ROSÉ & Bruno Mars", "sovenya Bocchi the Rock! OP". Keeps the leading chain of
 * names joined by "&" or ","; a two-word first name is kept when "&" follows it.
 */
function performerChain(text: string): string {
    const tokens = text.replace(/,/g, " , ").split(/\s+/).filter(Boolean);
    const first = tokens[0];
    if (first === undefined) return "";
    const isSep = (t: string | undefined) => t === "&" || t === "," || t === "and";
    const out = [first];
    let i = 1;
    if (tokens[1] && !isSep(tokens[1]) && isSep(tokens[2])) {
        out.push(tokens[1]);
        i = 2;
    }
    for (; ; i += 2) {
        const sep = tokens[i];
        const name = tokens[i + 1];
        if (sep === undefined || !isSep(sep) || !name || isSep(name)) break;
        out.push(sep, name);
    }
    return trimEnds(out.join(" ").replace(/\s+,/g, ","));
}

/** Song name after "<Series> Opening 2 Full …"; undefined when nothing follows the marker. */
function afterOpening(text: string): string | undefined {
    const m = groups(OPENING_TAIL.exec(text));
    if (!m) return undefined;
    const ws = trimEnds(m[1]).split(" ");
    const isLead = (w: string) => JUNK_WORD.has(w.toLowerCase()) || /^(?:theme|song)$/i.test(w);
    const start = ws.findIndex((w) => !isLead(w));
    const rest = stripTrailingJunk(start === -1 ? "" : ws.slice(start).join(" "));
    if (!/\p{L}/u.test(rest) || /^season\s+\d+$/i.test(rest) || isJunk(rest)) return undefined;
    return rest;
}

// ── Main ───────────────────────────────────────────────────────────────────

function stemOf(filename: string | undefined): string {
    if (!filename) return "";
    return filename.replace(/\.[a-z0-9]{2,4}$/i, "");
}

/** The raw name to parse: the tag title when it is usable, else the file name. */
function sourceName(input: TrackNameInput): { raw: string; fromTag: boolean } {
    // "X2Download.app - Dominic Fike - Mama's Boy": usable once the site name is cut off.
    const tag = input.tagTitle?.trim().replace(SITE_PREFIX, "");
    if (tag && !GARBAGE_TAG_TITLE.test(tag)) return { raw: tag, fromTag: true };
    return { raw: stemOf(input.filename), fromTag: false };
}

function normalizeRaw(raw: string): string {
    let s = raw.replace(/ᴴᴰ/g, " ");
    s = s.normalize("NFKC");
    s = s
        .replace(/''/g, '"')
        .replace(/[“”„«»＂]/g, '"')
        .replace(/[‘’ʼ`]/g, "'")
        .replace(/｜/g, "|");
    s = s.replace(SITE_PREFIX, "");
    s = s.replace(BITRATE, "");
    s = s.replace(/\*[^*]+\*/g, " "); // "*OFFICIAL FRIENDZONE ANTHEM*"
    s = s.replace(/(?:^|\s)#[\p{L}\p{N}_]+/gu, " "); // "#MikuChallenge"
    s = s.replace(/\s+prod\.?\s+by\s+[^()[\]]+$/i, ""); // "シャルル Prod. by キタニタツヤ"
    s = s.replace(/"([^"]+)"/g, (m: string, inner: string) => (isJunk(inner) ? " " : m)); // "With Lyrics"
    // "Title / Artist" and "Artist / Title" use a slash where others use a dash.
    if (!/\s[-–—]\s/.test(s)) s = s.replace(/\s+\/\s+/, " - ");
    // File names with underscores instead of spaces ("Nick_Cave_&_The_Bad_Seeds_...").
    if (s.includes("_")) s = s.replace(/_+-_+/g, " - ").replace(/_+/g, " ");
    // All spaces replaced by hyphens ("DNA-feat-Suzanne-Vega-Tom-s-Diner-7-Version").
    if (!/\s/.test(s) && (s.match(/-/g) ?? []).length >= 4) s = s.replace(/-/g, " ");
    s = s.replace(EMOJI, "  ");
    // Two or more spaces mark a removed separator (/, |, :, ►): "Daft Punk  Pomplamoose".
    s = s.replace(/\s{2,}/g, ` ${SEPARATOR} `);
    s = s.replace(re(`\\s*(?:[-–—]\\s*)?${SEPARATOR}(?:\\s*[-–—])?\\s*`, "gu"), ` ${SEPARATOR} `);
    return s.replace(re(`^[\\s${SEPARATOR}]+|[\\s${SEPARATOR}]+$`, "gu"), "");
}

function finish(result: ParsedTrackName, versions: string[]): ParsedTrackName {
    let title = squash(result.title);
    for (const v of versions) {
        if (!title.toLowerCase().includes(`(${v.toLowerCase()})`)) title = `${title} (${v})`;
    }
    const artist = squash(result.artist).replace(/^@/, "");
    return {
        ...result,
        title: title || result.title,
        artist,
        album: result.album ? squash(result.album) : undefined,
        needsLookup: result.needsLookup || artist === "",
    };
}

/** What the stages find besides artist and title; each fills in what it recognises. */
type Notes = { featured: string[]; versions: string[]; album?: string; year?: number };

/** Numbering, pipe-separated video titles and quoting quirks of uploads, normalised. */
function prepareName(raw: string): string {
    let s = normalizeRaw(raw);
    s = s.replace(/^\d{1,2}\.\s+(?=\p{L})/u, ""); // "01. Song"
    s = s.replace(/^\d{1,2}\s+-\s+(?=\p{L})/u, ""); // "05 - Song"

    // Pipe-separated video titles: keep the part with "Artist - Title" (or the cover credit).
    if (/\s\|+\s|\|\|/.test(s)) {
        const segs = s
            .split(/\s*\|+\s*/)
            .map(trimEnds)
            .filter(Boolean);
        s = segs.some((x) => /cover\s+by/i.test(x))
            ? segs.join(" ")
            : (segs.find((x) => /\s[-–—]\s/.test(x)) ?? segs[0] ?? s);
    }
    // Anime uploads quote the song: Opening FULL "KICK BACK by Kenshi Yonezu".
    s = s.replace(/(\b(?:opening|ending|op|ed)\b[^"]*?)"([^"]+)"/i, "$1『$2』");
    return s.replace(/([^\s])feat(?=[\s._])/g, "$1 feat"); // "コメディfeat Ado"
}

type BracketReading = {
    /** The name with brackets resolved; a quoted title stays as `quoteMarker`. */
    body: string;
    /** The name with every bracket removed: the title when nothing better is found. */
    plainTitle: string;
    /** 【Ado】MIRROR */
    artist?: string;
    /** 『Title』 in anime uploads. */
    quotedTitle?: string;
    quoteMarker: string;
    coverPerformer?: string;
    /** Set (possibly empty) when a note says the track covers another song. */
    coverOf?: string;
};

/** Decides what every bracketed group means; versions, features, source and year go to `notes`. */
function readBrackets(s: string, notes: Notes): BracketReading {
    let artistFromBracket: string | undefined;
    let titleFromBracket: string | undefined;
    let titleMarker = "";
    let coverPerformer: string | undefined;
    let coverOf: string | undefined;

    const { text, parts } = extractBrackets(s);
    let body = text;
    const plainTitle = squash(text.replace(/\d+/g, " ").replaceAll(SEPARATOR, " "));

    parts.forEach((part, i) => {
        const marker = `${i}`;
        let replacement = "";
        const isJapaneseQuote = "「『".includes(part.open);
        const inner = squash(part.inner.replace(/_/g, " "));
        const after = body.slice(body.indexOf(marker) + marker.length);
        if (!part.closed && !isJapaneseQuote) {
            // "{Yanagi": an opening bracket cut off by the downloader; "【ENG…" is a cut-off note.
            replacement = part.open === "【" ? "" : ` ${inner} `;
        } else if (
            "【[".includes(part.open) &&
            part.start &&
            part.closed &&
            !/^\s*by\s/i.test(after)
        ) {
            // 【Ado】MIRROR; 【MV】, 【K-ON!】 are not artists; 【ハク。Cover企画】 marks a cover.
            if (/cover/i.test(inner)) coverOf = "";
            else if (!NOT_ARTIST_TAG.test(inner) && !UKRAINIAN_TAIL.test(` ${inner}`))
                artistFromBracket = inner;
        } else if (
            isJapaneseQuote ||
            (part.open === "【" &&
                (/^\s*by\s/i.test(after) || OPENING.test(body.slice(0, body.indexOf(marker)))))
        ) {
            // 『Title』 in anime uploads; a quote right after TVアニメ / Album names something else,
            // and 「SPY×FAMILY」Opening … names the series.
            const before = body.slice(0, body.indexOf(marker));
            if (
                /(?:tv\s*アニメ|アニメ|映画|劇場版|album|アルバム)\s*$/i.test(before) ||
                isJunk(inner) ||
                (part.start && /^\s*(?:opening|ending|op|ed)\b/i.test(after))
            )
                replacement = "";
            else if (!titleFromBracket && !COVER_WORD.test(inner)) {
                titleFromBracket = inner;
                titleMarker = marker;
                replacement = marker;
            } else replacement = ` ${inner} `;
        } else if (part.open === "【" && !part.start) {
            replacement = ""; // 【涼宮ハルヒの憂鬱】 after the title: the anime's name
        } else {
            const kind = classifyBracket(inner, plainTitle);
            switch (kind.kind) {
                case "keep":
                    replacement = ` (${inner}) `;
                    break;
                case "version":
                    notes.versions.push(kind.label);
                    break;
                case "feat":
                    notes.featured.push(kind.names);
                    break;
                case "source":
                    notes.album ??= kind.source;
                    break;
                case "year":
                    notes.year ??= kind.year;
                    break;
                case "cover":
                    coverPerformer = kind.performer;
                    break;
                case "coverOf":
                    coverOf = kind.original;
                    replacement = "  "; // where the cover note was (the title side)
                    break;
            }
        }
        body = body.replace(marker, () => replacement);
    });
    return {
        body: squash(body),
        plainTitle,
        artist: artistFromBracket,
        quotedTitle: titleFromBracket,
        quoteMarker: titleMarker,
        coverPerformer,
        coverOf,
    };
}

/** Drops live notes, junk segments and a trailing year; says whether a separator remains. */
function dropNoise(
    input: string,
    isEurovision: boolean,
    notes: Notes
): { body: string; hadSeparator: boolean } {
    let body = input;
    // Eurovision uploads: "Artist Song LIVE Latvia Grand Final Eurovision 2024".
    const euro = re(`\\s+live\\s+.*eurovision(?:\\s+\\d{4})?$`).exec(body);
    if (euro) {
        body = body.slice(0, euro.index);
        notes.versions.push("Live");
    }

    // Pure-junk segments between separators ("Sweet Victory - David Glen Eisley - Lyrics").
    let segments = body
        .split(re(`\\s+(?:[-–—]|${SEPARATOR})\\s+`, "gu"))
        .map((x) => stripTrailingJunk(trimEnds(x)))
        // Labels in uploads: "… - DEL Records 2021".
        .filter((x) => x && !isJunk(x) && !/\brecords?\b(?:\s+\d{4})?$/i.test(x));
    // "Artist - Song - Country - Grand Final - Eurovision 2010".
    if (isEurovision && segments.length > 2) segments = segments.slice(0, 2);
    const hadSeparator = segments.length > 1;
    body = segments.join(" - ");

    // A year written after the title: "La Femme - Sur La Planche 2013".
    const trailingYear = /\s(1[89]\d\d|20\d\d)$/.exec(body);
    if (trailingYear && hadSeparator && !body.slice(0, -trailingYear[0].length).endsWith(" -")) {
        notes.year ??= Number(trailingYear[1]);
        body = trimEnds(body.slice(0, -trailingYear[0].length));
    }
    return { body: stripTrailingJunk(body), hadSeparator };
}

type Split = { artist: string; title: string; splitByName: boolean };

/** "<Series> Opening Full『Title』by Artist" / "Aimer「残響散歌」" / "…「Polaris」 BLUE ENCOUNT". */
function splitAroundQuote(body: string, quote: BracketReading, notes: Notes): Split {
    const [beforeQuote = "", afterQuote = ""] = body
        .split(quote.quoteMarker)
        .map((x) => trimEnds(x));
    let title = quote.quotedTitle ?? "";
    let artist = "";
    // 「Iro Kousui (色香水) - Yoh Kamiyama」: song and artist inside the quote.
    const inner = groups(
        /^(.+?)\s+(?:by|→)\s+(.+)$/i.exec(title) ??
            (beforeQuote === "" ? /^(.+?)\s+[-–—]\s+(.+)$/.exec(title) : null)
    );
    if (inner) {
        title = trimEnds(inner[1]);
        artist = trimEnds(inner[2]);
    }
    const afterBy = groups(/^(?:by|→)\s+(.+?)(?:\s+[-–—]\s+.*)?$/i.exec(afterQuote));
    const afterFeat = groups(/^(?:feat\.?|ft\.?)\s*(\S+)(.*)$/i.exec(afterQuote));
    if (afterFeat) {
        // 『フールフールフール』 feat. Ado (fool,fool,fool)
        notes.featured.push(afterFeat[1]);
        const kept = afterFeat[2].match(/\([^)]*\)/g);
        if (kept) title = `${title} ${kept.join(" ")}`;
    }
    if (!artist && afterBy) artist = stripTrailingJunk(afterBy[1]);
    if (
        !artist &&
        !afterFeat &&
        afterQuote &&
        words(afterQuote).length <= 3 &&
        OPENING.test(beforeQuote)
    )
        artist = stripTrailingJunk(afterQuote);
    if (!artist && beforeQuote && !OPENING.test(beforeQuote) && words(beforeQuote).length <= 3)
        artist = beforeQuote;
    if (OPENING.test(beforeQuote))
        notes.album ??= trimEnds(
            beforeQuote.replace(
                re(`${B}(?:season\\s+\\d+\\s+)?(?:opening|ending|op|ed|opopening).*$`),
                ""
            )
        );
    return { artist, title, splitByName: false };
}

/** A name without brackets to go by: separators, "by" credits, or the words themselves. */
function splitName(
    body: string,
    input: TrackNameInput,
    tagArtist: string,
    notes: Notes,
    result: ParsedTrackName
): Split {
    const sep = groups(/^(.+?)\s+[-–—]\s+(.+)$/.exec(body));
    const glued = groups(/^(.+?[^\s-])[-–—]\s+(.+)$/.exec(body)); // "Set It Off- Partners In Crime"
    const byMatch = groups(/^(.*?)\s+(?:performed\s+)?by\s+(.+)$/i.exec(body));
    if (sep) {
        const split = splitSeparated(
            trimEnds(sep[1]),
            trimEnds(sep[2]),
            tagArtist,
            input.tagAlbum,
            notes.album,
            result
        );
        notes.album = split.album;
        const { artist, title } = split;
        return { artist, title, splitByName: !!artist && !!title };
    }
    if (glued) {
        return { artist: trimEnds(glued[1]), title: trimEnds(glued[2]), splitByName: false };
    }
    if (byMatch && OPENING.test(byMatch[1])) {
        // "Dr Stone Opening 2 Full Sangenshoku by PELICAN FANCLUB".
        const title = afterOpening(byMatch[1]) ?? trimEnds(byMatch[1]);
        return { artist: trimEnds(byMatch[2]), title, splitByName: false };
    }
    if (byMatch && /^[\p{Lu}\p{N}@]/u.test(byMatch[2]) && words(byMatch[2]).length <= 5) {
        // "Caramelldansen by Caramella Girls", "… Max & Chloe By Jonathan Morali".
        let title = trimEnds(byMatch[1]);
        const ost = groups(re(`^(.*?)\\s+${B}(?:soundtrack|ost)${E}\\s+(.+)$`).exec(title));
        if (ost) {
            notes.album ??= trimEnds(ost[1]);
            title = trimEnds(ost[2]);
        }
        return { artist: trimEnds(byMatch[2]), title, splitByName: false };
    }
    return { ...splitUnseparated(body, tagArtist, notes, result), splitByName: false };
}

/** No separator and no credit: version words, soundtrack names, scripts and the tag decide. */
function splitUnseparated(
    body: string,
    tagArtist: string,
    notes: Notes,
    result: ParsedTrackName
): { artist: string; title: string } {
    let artist = "";
    let title = trimEnds(body.replace(/\s+by$/i, ""));
    // "… ЗАВЕДУ КОТА live", "… шоубіз демка": a trailing version word.
    const versionWord = groups(re(`\\s+(live|демка|demo)$`).exec(title));
    if (versionWord) {
        notes.versions.push(/live/i.test(versionWord[1]) ? "Live" : "Demo");
        title = title.slice(0, title.length - versionWord[0].length); // the pattern ends at $
    }
    // "Doki Doki Literature Club! OST Your Reality": the source, then the song.
    const ostMiddle = groups(re(`^(.+?)\\s+${B}(?:ost|soundtrack)${E}\\s+(.+)$`).exec(title));
    // "イート jon YAKITORY feat Ado eat …": Japanese title, artist, featured singer.
    const jpFirst = groups(
        re(
            "^([\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Han}][^\\s]*)\\s+([\\p{Script=Latin}][^]*?)\\s+feat\\.?\\s+(\\S+)"
        ).exec(title)
    );
    if (ostMiddle && !OPENING.test(ostMiddle[1])) {
        notes.album ??= trimEnds(ostMiddle[1]);
        title = trimEnds(ostMiddle[2]);
        result.needsLookup = true;
    } else if (jpFirst) {
        title = jpFirst[1];
        artist = trimEnds(jpFirst[2]);
        notes.featured.push(jpFirst[3]);
    }
    if (OPENING.test(title)) {
        // "Jujutsu Kaisen … Ending FULL more than words": the song follows the marker.
        const song = afterOpening(title);
        if (song) {
            notes.album ??= trimEnds(
                title
                    .slice(0, title.length - song.length)
                    .replace(OPENING, " ")
                    .replace(/\b(?:full|tv|season\s+\d+|\d+)\b/gi, " ")
            );
            title = song;
        }
        result.needsLookup = true;
    }
    if (artist) return { artist, title }; // Japanese title first

    const colon = groups(/^(.+?):\s+(.+)$/.exec(title));
    const script = groups(SCRIPT_SPLIT.exec(title));
    if (colon && tagArtist && sameName(colon[1], tagArtist)) {
        // "Metallica: Enter Sandman" when the tag confirms the artist.
        return { artist: trimEnds(colon[1]), title: trimEnds(colon[2]) };
    }
    if (tagArtist && nameKey(title).startsWith(nameKey(tagArtist)) && title.includes(" ")) {
        // "System Of A Down Banana" with a matching tag.
        const n = words(tagArtist).length;
        const ws = title.split(" ");
        if (sameName(ws.slice(0, n).join(" "), tagArtist)) {
            return { artist: tagArtist, title: ws.slice(n).join(" ") };
        }
        return { artist: tagArtist, title };
    }
    if (script && !tagArtist && !OPENING.test(script[1]) && /\p{L}.*\p{L}/u.test(script[1])) {
        // "Rohata Zhaba Лісовик", "MONO NO AWARE かむかもしかもにどもかも！".
        return { artist: trimEnds(script[1]), title: trimEnds(script[2]) };
    }
    return { artist: tagArtist, title };
}

/** The main artist without channel notes and transliterations, and anyone featured in it. */
function cleanArtistName(artist: string): [string, string | undefined] {
    let clean = stripTrailingJunk(trimEnds(artist))
        .replace(re(`\\s+${B}(?:op|ed)\\d*$`), "") // "Masayoshi Oishi OP"
        .replace(/\s*\([^)]*\)$/, ""); // "しぐれうい (9さい)"
    // "МоторРолла MotoRRolla": the name followed by its transliteration.
    const translit = groups(
        re("^(\\p{Script=Cyrillic}\\S*)\\s+(\\p{Script=Latin}\\S*)$").exec(clean)
    );
    if (translit && Math.abs(translit[1].length - translit[2].length) <= 2) clean = translit[1];
    return splitFeaturing(clean);
}

/** The title without quotes, junk and cover words; trailing features move to `featured`. */
function cleanTitle(input: string, featured: string[], result: ParsedTrackName): string {
    let title = liftTrailingFeat(stripTrailingJunk(trimEnds(input)), featured);
    // Quotes around the whole title: Skillet - "Feel Invincible"; a quoted title before a note.
    title = title.replace(/^"(.+)"$/, "$1").replace(/^'(.+)'$/, "$1");
    title = title.replace(/^"([^"]+)"\s+\([^)]*\)$/, "$1");
    // 【ハク。Cover企画】MONO NO AWARE "かむかもしかもにどもかも！": the quoted part is the song.
    const quotedSong = groups(/^(.+?)\s+"([^"]+)"$/.exec(title));
    if (quotedSong && result.isCover) title = quotedSong[2];
    // Ado's "歌いました" (I sang it) marks a cover; the word itself is not part of the title.
    if (/歌いました|歌ってみた|utattemita/i.test(title)) {
        result.isCover = true;
        title = trimEnds(title.replace(/\s*(?:歌いました|歌ってみた|utattemita)\s*/i, " "));
    }
    return title;
}

export function parseTrackName(input: TrackNameInput): ParsedTrackName {
    const { raw, fromTag } = sourceName(input);
    const tagArtist = cleanTagArtist(input.tagArtist);
    const result: ParsedTrackName = { title: "", artist: "", isCover: false, needsLookup: false };
    if (!raw) return finish({ ...result, title: stemOf(input.filename), artist: tagArtist }, []);

    const name = prepareName(raw);
    const notes: Notes = { featured: [], versions: [] };
    const brackets = readBrackets(name, notes);
    // "Overnight (La Monde cover) - Qveen Herby": the side with the note is the song.
    const coverNoteLeft = brackets.coverOf !== undefined && /^[^-–—]*/.test(brackets.body);
    if (brackets.coverOf !== undefined) result.isCover = true;
    const { body } = dropNoise(
        squash(brackets.body.replace(//g, " ")),
        /eurovision/i.test(name),
        notes
    );

    // Covers.
    const cover = parseCover(body, brackets.coverPerformer, notes.featured, tagArtist);
    if (cover) {
        return finish(
            { ...cover, album: cover.album ?? notes.album, year: notes.year },
            notes.versions
        );
    }
    const coverSep = groups(/^(.+?)\s+[-–—]\s+(.+)$/.exec(body));
    if (coverNoteLeft && coverSep) {
        // "Overnight (La Monde cover) - Qveen Herby".
        return finish(
            {
                ...result,
                title: withFeat(trimEnds(coverSep[1]), notes.featured),
                artist: trimEnds(coverSep[2]),
                isCover: true,
                album: notes.album,
                year: notes.year,
            },
            notes.versions
        );
    }

    const split = brackets.quotedTitle
        ? splitAroundQuote(body, brackets, notes)
        : brackets.artist
          ? { artist: brackets.artist, title: trimEnds(body), splitByName: false }
          : splitName(body, input, tagArtist, notes, result);
    // A trusted tag fills in when the name had no artist.
    const artist = split.artist || (brackets.quotedTitle ? "" : tagArtist);

    const separated = /\s[-–—]\s/.test(body);
    // "miki matsubara-stay With Me": a dash without spaces may separate artist and title.
    if (/\p{L}[-–—]\p{L}/u.test(split.title) && !separated) result.needsLookup = true;
    if (tagArtist && CHANNEL_LIKE.test(input.tagArtist ?? "")) result.needsLookup = true;
    // Several words, no separator: artist and title may be glued together.
    if (!separated && !brackets.quotedTitle && !brackets.artist && words(split.title).length >= 4)
        result.needsLookup = true;

    const [mainArtist, featInArtist] = cleanArtistName(artist);
    if (featInArtist) notes.featured.push(featInArtist);
    const title = cleanTitle(split.title, notes.featured, result);
    if (COVER_WORD.test(raw)) result.isCover = true;
    if (fromTag && tagArtist && !sameName(mainArtist, tagArtist) && !result.isCover)
        result.needsLookup = true;

    const parsed = finish(
        {
            ...result,
            artist: trimEnds(mainArtist),
            title: withFeat(title || trimEnds(brackets.plainTitle), notes.featured),
            album: notes.album,
            year: notes.year,
        },
        notes.versions
    );
    if (parsed.needsLookup && !parsed.isCover) {
        // The catalogue search works best without "(feat. …)", "(Live)" and similar notes.
        const bare = (t: string) => trimEnds(t.replace(/(?:\s*\([^)]*\))+$/, "")) || t;
        const bareTitle = bare(title || brackets.plainTitle);
        const artistSide = trimEnds(mainArtist);
        const fromSeries = OPENING.test(normalizeRaw(raw)) || !!notes.album;
        parsed.lookup =
            split.splitByName && artistSide
                ? { query: `${artistSide} - ${bareTitle}`, artist: artistSide, title: bareTitle }
                : { query: bareTitle, fromSeries };
    }
    return parsed;
}

/** "Left - Right": which side is the artist, plus soundtrack prefixes and album middles. */
function splitSeparated(
    leftIn: string,
    rightIn: string,
    tagArtist: string,
    tagAlbum: string | undefined,
    albumIn: string | undefined,
    result: ParsedTrackName
): { artist: string; title: string; album?: string } {
    let left = leftIn.replace(re(`^.*${B}music\\s+video:?\\s+`), ""); // "Brawl Stars Music Video Good Randoms"
    let right = rightIn;
    let album = albumIn;

    const third = groups(/^(.+?)\s+[-–—]\s+(.+)$/.exec(right));
    if (third && hasCyrillic(third[1]) && isLatinOnly(third[2])) {
        // "ZWYNTAR - Ти Не Бог  Not A God": the last part translates the title.
        right = trimEnds(third[1]);
    } else if (third && (OPENING.test(third[2]) || /^"/.test(third[2]))) {
        // "JAM Project - THE HERO !! - "One Punch Man" Opening Theme": the last part is the source.
        right = trimEnds(third[1]);
    } else if (third) {
        if (re(`${B}(?:soundtrack|ost)${E}`).test(left)) {
            // "Alan Wake Soundtrack 05 - Anomie Belle - How Can I Be Sure".
            album ??= trimEnds(left.replace(re(`${B}(?:soundtrack|ost)${E}.*$`), ""));
            left = trimEnds(third[1]);
            right = trimEnds(third[2]);
        } else if (!OPENING.test(left) && (!tagAlbum || sameName(third[1], tagAlbum))) {
            // "Lady Gaga - The Fame - Poker Face".
            album ??= trimEnds(third[1]);
            right = trimEnds(third[2]);
        }
    }

    const rightBy = groups(/^(.*?)\s+(?:performed\s+)?by\s+(.+)$/i.exec(right));
    const onlyBy = groups(/^(?:performed\s+)?by\s+(.+)$/i.exec(right));
    if (onlyBy) {
        // "The Devils Swing ► Performed by Caleb Hyles".
        return { artist: trimEnds(onlyBy[1]), title: left, album };
    }
    if (re(`${B}(?:soundtrack|ost)${E}`).test(left) && rightBy) {
        // "Life Is Strange Soundtrack - Lua By Bright Eyes".
        album ??= trimEnds(left.replace(re(`${B}(?:soundtrack|ost)${E}.*$`), ""));
        return { artist: trimEnds(rightBy[2]), title: trimEnds(rightBy[1]), album };
    }
    if (OPENING.test(left)) {
        album ??= trimEnds(
            left.replace(re(`${B}(?:season\\s+\\d+\\s+)?(?:opening|ending|op|ed)\\s*\\d*.*$`), "")
        );
        if (rightBy)
            return {
                artist: trimEnds(rightBy[2]),
                title: afterOpening(rightBy[1]) ?? trimEnds(rightBy[1]),
                album,
            };
        // "Boku no Hero Academia OP 1 - The Day": series on the left, no artist.
        result.needsLookup = true;
        return { artist: "", title: right, album };
    }
    // "Hollow Knight OST - Hornet": the left side is the source, not the artist.
    if (re(`${B}(?:ost|soundtrack)${E}$`).test(left)) {
        album ??= trimEnds(left.replace(re(`\\s*${B}(?:ost|soundtrack)${E}$`), ""));
        result.needsLookup = true;
        return { artist: tagArtist, title: right, album };
    }
    // "Jiyuu No Tsubasa" - Linked Horizon: the quoted side is the title.
    const quotedLeft = groups(/^"([^"]+)"$/.exec(left));
    if (quotedLeft && !/^".*"$/.test(right)) {
        const artist = /^\p{Ll}/u.test(right) ? "" : right; // a lower-case description is not a name
        return { artist, title: quotedLeft[1], album };
    }
    const rightName = nameKey(right.replace(/\s*\([^)]*\)/g, ""));
    const core = tagArtist ? tagCore(tagArtist) : "";
    if (
        core &&
        (rightName === core || rightName.startsWith(core)) &&
        !nameKey(left).startsWith(core)
    ) {
        // "In The End - Linkin Park", "Can't Hold Us - Macklemore & Ryan Lewis": reversed order,
        // confirmed by the tag.
        return { artist: right, title: left, album };
    }
    const channel = groups(CHANNEL_SUFFIX.exec(right));
    if (channel && !/\s/.test(right) && !tagArtist) {
        // "One Way Or Another - BlondieMusicOfficial".
        return { artist: channel[1], title: left, album };
    }
    const latinLeft = isLatinOnly(left);
    const cjk = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
    if (/\s?(?:feat\.?|ft\.?)\s*\S/i.test(left) && latinLeft && cjk.test(right)) {
        // "Stick Candy feat.Ado - 南雲ゆうき": "Title feat. X - Producer".
        return { artist: right, title: left, album };
    }
    if (
        cjk.test(left) &&
        !isLatinOnly(left) &&
        isLatinOnly(right) &&
        /(?:feat\.?|ft\.?)\s/i.test(right)
    ) {
        // "フロイトメタ  biz feat Ado": Japanese title, then the artist with a featured singer.
        return { artist: right, title: left, album };
    }
    // Without a tag to confirm it, "A - B" may also be "Title - Artist": worth a check online.
    if (!tagArtist || (!sameName(left, tagArtist) && !nameKey(left).includes(nameKey(tagArtist))))
        result.needsLookup = true;
    return { artist: left, title: right, album };
}

/** "Title [from Source] UKR cover by Performer [Original] українською" and similar. */
function parseCover(
    body: string,
    bracketPerformer: string | undefined,
    featured: string[],
    tagArtist: string
): ParsedTrackName | undefined {
    const byInBody = groups(
        re(
            `^(.*?)\\s*${B}(?:ukr\\s+|ua\\s+|english\\s+dub\\s+|ukrainian\\s+)?cover\\s+by(?:\\s+@?(.+))?$`
        ).exec(body)
    );
    let songPart: string;
    let performerRaw: string | undefined;
    let album: string | undefined;
    if (byInBody) {
        songPart = trimEnds(byInBody[1]);
        performerRaw = byInBody[2];
    } else if (bracketPerformer) {
        songPart = body;
        performerRaw = bracketPerformer;
    } else if (COVER_WORD.test(body) && !/歌いました|歌ってみた|utattemita/i.test(body)) {
        // "Tom s Diner Cover AnnenMayKantereit x Giant Rooks": song, "Cover", performer.
        const middle = groups(
            re(`^(.+?)\\s+${B}cover${E}\\s+(?!by\\b|ft\\b|feat\\b)(.+)$`).exec(
                body.replace(UKRAINIAN_TAIL, "")
            )
        );
        if (middle) {
            const [performer, feat] = splitFeaturing(trimEnds(middle[2]));
            if (feat) featured.push(feat);
            return {
                title: withFeat(trimEnds(middle[1]), featured),
                artist: performer,
                isCover: true,
                needsLookup: true,
            };
        }
        // "Habits - Vintage 1930's Jazz Tove Lo Cover ft. Haley Reinhart": a featured singer.
        let rest = body.replace(UKRAINIAN_TAIL, "");
        const ft = groups(re(`${B}cover${E}\\s+(?:ft\\.?|feat\\.?)\\s+(.+)$`).exec(rest));
        if (ft) {
            featured.push(trimEnds(ft[1]));
            rest = rest.slice(0, rest.length - ft[0].length) + " cover"; // the pattern ends at $
        }
        // "It's Not Like I Like You!! - Static P UKRAINIAN cover УКРАЇНСЬКОЮ": no performer.
        const cleaned = trimEnds(rest.replace(COVER_WORD, " "));
        const sep = groups(/^(.+?)\s+[-–—]\s+(.+)$/.exec(cleaned));
        return {
            title: withFeat(trimEnds(sep ? sep[1] : cleaned), featured),
            artist: tagArtist,
            isCover: true,
            needsLookup: true,
        };
    } else {
        return undefined;
    }

    const from = groups(/^(.*?)\s+from\s+(?:the\s+(?:series|movie|game)\s+)?(.+)$/i.exec(songPart));
    if (from) {
        songPart = trimEnds(from[1]);
        album = trimEnds(from[2].replace(re(`\\s+${B}(?:op|ed|ost|opening|ending)\\s*\\d*$`), ""));
    }
    // When the song part already names its source, nothing follows the performer's name.
    const sourceGiven = !!from || OPENING.test(songPart);

    let performer = "";
    if (performerRaw) {
        let p = trimEnds(performerRaw.replace(UKRAINIAN_TAIL, ""));
        p = p.split(/\s+[-–—]\s+/)[0] ?? p; // "Oli - PSY": the original artist after a separator
        p = p.replace(/^@/, "");
        performer = sourceGiven ? trimEnds(p.replace(/\s*&\s*$/, "")) : performerChain(p);
    }
    const sep = groups(/^(.+?)\s+[-–—]\s+(.+)$/.exec(songPart));
    if (sep) {
        album ??= trimEnds(sep[1].replace(re(`\\s+${B}(?:op|ed)\\d*$`), ""));
        songPart = trimEnds(sep[2]);
    }
    songPart = afterOpening(songPart) ?? songPart;
    songPart = songPart.replace(/\s+by\s+.+$/i, ""); // "Caramelldansen by Caramella Girls"
    const title = stripTrailingJunk(trimEnds(songPart)) || trimEnds(songPart);
    return {
        title: withFeat(title, featured),
        artist: performer || "",
        album,
        isCover: true,
        needsLookup: !performer && !tagArtist,
    };
}

/**
 * Titles that come from a recognition service (Shazam): only the version noise goes,
 * "(2022 Remaster)" and "(2015 Remastered Version)"; "(feat. X)" and real versions stay.
 */
export function cleanServiceTitle(title: string): string {
    const { text, parts } = extractBrackets(title.normalize("NFKC"));
    let body = text;
    const versions: string[] = [];
    parts.forEach((part, i) => {
        const marker = `\uE000${i}\uE000`;
        const kind = classifyBracket(part.inner, title);
        let replacement = ` (${squash(part.inner)}) `;
        if (kind.kind === "drop" || kind.kind === "year") replacement = "";
        else if (kind.kind === "version") {
            versions.push(kind.label);
            replacement = "";
        } else if (kind.kind === "feat") replacement = ` (feat. ${trimEnds(kind.names)}) `;
        body = body.replace(marker, () => replacement);
    });
    body = trimEnds(squash(body.replace(/\s+-\s+(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?$/i, "")));
    return finish({ title: body, artist: "", isCover: false, needsLookup: false }, versions).title;
}

/** Answer of the online check (POST /analysis/names). */
export type NameLookupAnswer = {
    artist: string | null;
    title: string | null;
    source: string | null;
};

/**
 * Applies an online answer to a parsed name, or returns null to keep the parsed one.
 *
 * - A split from the catalogue replaces the parsed artist; the title stays the file's own text
 *   with its notes ("(feat. …)", "(Live)") kept.
 * - "agreement" only fills an empty artist of a bare title, and only when the title is long
 *   enough to be distinctive or the artist is already in the library; never for anime/game
 *   uploads, where a same-named popular song is usually a different one.
 */
export function applyNameLookup(
    parsed: ParsedTrackName,
    answer: NameLookupAnswer | undefined,
    libraryArtistKeys: ReadonlySet<string>
): { artist: string; title: string } | null {
    if (!answer?.artist || parsed.isCover) return null;
    if (answer.source === "agreement") {
        const distinctive =
            words(parsed.title).length >= 4 || libraryArtistKeys.has(nameKey(answer.artist));
        if (parsed.artist || parsed.lookup?.fromSeries || !distinctive) return null;
        return { artist: answer.artist, title: parsed.title };
    }
    const notes = (parsed.title.match(/(?:\s*\([^)]*\))+$/) ?? [""])[0].trim();
    const title = answer.title ? `${answer.title}${notes ? ` ${notes}` : ""}` : parsed.title;
    return { artist: answer.artist, title };
}
