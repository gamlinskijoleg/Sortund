import type { MusicTrack } from "../data/types";
import { pathFromUri } from "./music-folder";

export type M3UEntry = {
    path: string;
    title?: string;
    artist?: string;
    durationSec?: number;
};

/** Text for one playlist line: a line break inside a tag would split the entry. */
const oneLine = (v: string) => v.replace(/\s*[\r\n]+\s*/g, " ").trim();

/** Extended M3U playlist that other players (VLC, Poweramp, foobar2000…) understand (REQ 50). */
export function buildM3U(name: string, tracks: MusicTrack[]): string {
    const lines = ["#EXTM3U", `#PLAYLIST:${oneLine(name)}`];
    for (const t of tracks) {
        const seconds = t.duration ? Math.round(t.duration / 1000) : -1;
        const label = t.artist ? `${oneLine(t.artist)} - ${oneLine(t.title)}` : oneLine(t.title);
        lines.push(`#EXTINF:${seconds},${label}`);
        lines.push(pathFromUri(t.sourceUri));
    }
    return lines.join("\n") + "\n";
}

export function parseM3U(text: string): { name?: string; entries: M3UEntry[] } {
    const entries: M3UEntry[] = [];
    let name: string | undefined;
    let pending: Omit<M3UEntry, "path"> | null = null;

    for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        if (line.startsWith("#PLAYLIST:")) {
            name = line.slice("#PLAYLIST:".length).trim() || undefined;
        } else if (line.startsWith("#EXTINF:")) {
            const body = line.slice("#EXTINF:".length);
            const comma = body.indexOf(",");
            const duration = Number.parseInt(comma >= 0 ? body.slice(0, comma) : body, 10);
            const label = comma >= 0 ? body.slice(comma + 1).trim() : "";
            const dash = label.indexOf(" - ");
            pending = {
                durationSec: Number.isFinite(duration) && duration > 0 ? duration : undefined,
                artist: dash >= 0 ? label.slice(0, dash).trim() : undefined,
                title: dash >= 0 ? label.slice(dash + 3).trim() : label || undefined,
            };
        } else if (!line.startsWith("#")) {
            entries.push({ path: line, ...(pending ?? {}) });
            pending = null;
        }
    }
    return { name, entries };
}

/** Lower-case path segments without scheme, drive letter and "." / ".." parts. */
function segments(path: string): string[] {
    return pathFromUri(path)
        .replace(/\\/g, "/")
        .toLowerCase()
        .split("/")
        .filter((s) => s && s !== "." && s !== ".." && !/^[a-z]:$/.test(s));
}

/** Number of equal trailing path segments ("Album A/01.mp3" vs ".../Music/Album A/01.mp3" → 2). */
function commonTail(a: string[], b: string[]): number {
    let n = 0;
    while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
    return n;
}

const norm = (v: string | undefined) => (v ?? "").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Maps playlist entries to library tracks by file name; files with the same name (e.g.
 * "01 Intro.mp3" in several albums) are told apart by how many parent folders match, so full,
 * relative and Windows paths all work. Entries without a matching file name fall back to
 * "artist - title" from #EXTINF. Returns asset ids in playlist order (repeats and unmatched skipped).
 */
export function matchM3UEntries(
    entries: M3UEntry[],
    tracks: MusicTrack[]
): { assetIds: string[]; unmatched: M3UEntry[] } {
    const byName = new Map<string, { assetId: string; parts: string[] }[]>();
    const byMeta = new Map<string, string>();
    for (const t of tracks) {
        const parts = segments(t.sourceUri);
        const name = parts[parts.length - 1];
        if (name) byName.set(name, [...(byName.get(name) ?? []), { assetId: t.assetId, parts }]);
        byMeta.set(`${norm(t.artist)}|${norm(t.title)}`, t.assetId);
    }

    const assetIds = new Set<string>();
    const unmatched: M3UEntry[] = [];
    for (const e of entries) {
        const parts = segments(e.path);
        let best: { assetId: string; tail: number } | undefined;
        for (const candidate of byName.get(parts[parts.length - 1] ?? "") ?? []) {
            const tail = commonTail(parts, candidate.parts);
            if (!best || tail > best.tail) best = { assetId: candidate.assetId, tail };
        }
        const id =
            best?.assetId ??
            (e.title ? byMeta.get(`${norm(e.artist)}|${norm(e.title)}`) : undefined);
        if (id) assetIds.add(id);
        else unmatched.push(e);
    }
    return { assetIds: [...assetIds], unmatched };
}
