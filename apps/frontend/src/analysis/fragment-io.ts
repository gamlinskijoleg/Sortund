import { Directory, File, FileMode, Paths } from "expo-file-system";
import type { MusicTrack } from "../data/types";
import {
    FLAC_MAGIC,
    compressedRange,
    concatBytes,
    containerOf,
    flacBlockHeader,
    flacFragment,
    middleRange,
    mp3AudioStart,
    parseWavHeader,
    wavDataLength,
    wavFragment,
    wavMiddleOffset,
} from "./fragment";

const HEADER_PROBE = 64 * 1024;
/** Upload limit of the backend. */
export const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
/** Extra bytes for Ogg so the stream headers (comments, artwork) do not eat into the 30 s. */
const OGG_SLACK = 256 * 1024;

export type FragmentFailure = "missing" | "unsupported" | "tooLarge";

export class FragmentError extends Error {
    constructor(readonly reason: FragmentFailure) {
        super(`Cannot create the fragment: ${reason}`);
    }
}

export function readRange(file: File, start: number, length: number): Uint8Array {
    // Read-only: the app may read files in Music but is not allowed to write them.
    const handle = file.open(FileMode.ReadOnly);
    try {
        handle.offset = start;
        return handle.readBytesSync(length);
    } finally {
        handle.close();
    }
}

/** Like readRange, but the bytes are read off the JS thread (fragments are up to several MB). */
async function readRangeAsync(file: File, start: number, length: number): Promise<Uint8Array> {
    const handle = file.open(FileMode.ReadOnly);
    try {
        handle.offset = start;
        return await handle.readBytes(length);
    } finally {
        handle.close();
    }
}

/**
 * Reads FLAC metadata blocks one by one without allocating buffers for skipped blocks (such as
 * large embedded cover art). Returns STREAMINFO (marked last) and the byte offset of audio frames.
 */
export function readFlacLayout(file: File): { streamInfo: Uint8Array; audioStart: number } | null {
    // Read-only: the app may read files in Music but is not allowed to write them.
    const handle = file.open(FileMode.ReadOnly);
    try {
        const magic = handle.readBytesSync(4);
        if (
            magic.length < 4 ||
            magic[0] !== FLAC_MAGIC[0] ||
            magic[1] !== FLAC_MAGIC[1] ||
            magic[2] !== FLAC_MAGIC[2] ||
            magic[3] !== FLAC_MAGIC[3]
        ) {
            return null;
        }
        let offset = 4;
        let streamInfo: Uint8Array | null = null;
        for (;;) {
            const blockHeader = handle.readBytesSync(4);
            if (blockHeader.length < 4) return null;
            const { isLast, type, length } = flacBlockHeader(blockHeader);
            if (type === 0) {
                const body = handle.readBytesSync(length);
                if (body.length < length) return null;
                streamInfo = concatBytes(blockHeader, body);
                streamInfo[0] = 0x80; // last-metadata-block flag, type 0
            } else {
                handle.offset = offset + 4 + length;
            }
            offset += 4 + length;
            if (isLast) break;
        }
        return streamInfo ? { streamInfo, audioStart: offset } : null;
    } finally {
        handle.close();
    }
}

export type Fragment = { uri: string; filename: string; cleanup: () => void };

/**
 * Prepares the upload of at most 30 seconds of a track: writes the fragment to the cache
 * directory and returns its URI. M4A cannot be cut without re-encoding, so the file itself is
 * uploaded when it fits the upload limit.
 */
export async function createFragment(track: MusicTrack): Promise<Fragment> {
    const file = new File(track.sourceUri);
    if (!file.exists) throw new FragmentError("missing");
    const size = file.size;
    const filename =
        track.filename ?? decodeURIComponent(track.sourceUri.split("/").pop() ?? "track.mp3");
    const container = containerOf(filename);

    let bytes: Uint8Array;
    switch (container) {
        case "mp3": {
            const start = mp3AudioStart(readRange(file, 0, 10));
            const range = middleRange(size, start, track.duration);
            bytes = await readRangeAsync(file, range.start, range.length);
            break;
        }
        case "wav": {
            const header = readRange(file, 0, Math.min(size, HEADER_PROBE));
            const layout = parseWavHeader(header);
            if (!layout) throw new FragmentError("unsupported");
            const maxPcm = Math.max(0, MAX_UPLOAD_BYTES - layout.headerEnd);
            const rawLen = Math.min(wavDataLength(layout), maxPcm);
            const pcmLen = rawLen - (rawLen % layout.blockAlign);
            const pcm = await readRangeAsync(
                file,
                layout.headerEnd + wavMiddleOffset(layout, pcmLen),
                pcmLen
            );
            bytes = wavFragment(header, layout, pcm);
            break;
        }
        case "flac": {
            const layout = readFlacLayout(file);
            if (!layout) throw new FragmentError("unsupported");
            const range = compressedRange(size, layout.audioStart, track.duration);
            const maxAudio = Math.max(
                0,
                MAX_UPLOAD_BYTES - FLAC_MAGIC.length - layout.streamInfo.length
            );
            const audioLen = Math.min(range.length, maxAudio);
            const audio = await readRangeAsync(file, range.start, audioLen);
            // A cut-off stream must end at a frame boundary and state its real length.
            bytes =
                range.start + audioLen < size
                    ? flacFragment(layout.streamInfo, audio)
                    : concatBytes(FLAC_MAGIC, layout.streamInfo, audio);
            break;
        }
        case "ogg": {
            const range = compressedRange(size, 0, track.duration);
            bytes = await readRangeAsync(file, 0, Math.min(size, range.length + OGG_SLACK));
            break;
        }
        case "m4a": {
            if (size > MAX_UPLOAD_BYTES) throw new FragmentError("tooLarge");
            // Uploaded as is: copying it would read up to 12 MB into JS and write it back.
            return { uri: file.uri, filename, cleanup: () => undefined };
        }
        default:
            throw new FragmentError("unsupported");
    }

    if (bytes.length > MAX_UPLOAD_BYTES) bytes = bytes.subarray(0, MAX_UPLOAD_BYTES);

    const dir = new Directory(Paths.cache, "fragments");
    if (!dir.exists) dir.create({ intermediates: true });
    const out = new File(dir, `${track.assetId}_${Date.now()}.${filename.split(".").pop()}`);
    out.create({ overwrite: true });
    await out.write(bytes);
    return {
        uri: out.uri,
        filename,
        cleanup: () => {
            try {
                if (out.exists) out.delete();
            } catch {
                // the cache directory is cleaned by the system anyway
            }
        },
    };
}
