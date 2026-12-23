/**
 * Cuts a ≤ 30-second fragment out of an audio file without decoding it, so only a small
 * part of the track is uploaded (from the middle where the container allows it). Pure functions over bytes — I/O lives in fragment-io.ts.
 */

import { ascii, setU32, syncsafe, u16, u24, u32, u8 } from "../utils/bytes";

export const FRAGMENT_SECONDS = 30;

export type Container = "mp3" | "wav" | "flac" | "ogg" | "m4a" | "unknown";

export function containerOf(filename: string): Container {
    const ext = filename.toLowerCase().split(".").pop() ?? "";
    if (ext === "mp3") return "mp3";
    if (ext === "wav") return "wav";
    if (ext === "flac") return "flac";
    if (ext === "ogg" || ext === "oga" || ext === "opus") return "ogg";
    if (ext === "m4a" || ext === "mp4" || ext === "aac") return "m4a";
    return "unknown";
}

/** Byte offset where MP3 audio frames start (after an ID3v2 tag, if any). */
export function mp3AudioStart(header: Uint8Array): number {
    if (header.length >= 10 && header[0] === 0x49 && header[1] === 0x44 && header[2] === 0x33) {
        const size = syncsafe(header, 6);
        const footer = header[3] === 4 && (u8(header, 5) & 0x10) !== 0 ? 10 : 0;
        return 10 + size + footer;
    }
    return 0;
}

/**
 * Byte range covering the first `seconds` of compressed audio, estimated from the average bitrate
 * (file size / duration). Works for CBR and VBR alike.
 */
export function compressedRange(
    fileSize: number,
    audioStart: number,
    durationMs: number,
    seconds = FRAGMENT_SECONDS
): { start: number; length: number } {
    const audioBytes = Math.max(0, fileSize - audioStart);
    if (!durationMs || durationMs <= seconds * 1000)
        return { start: audioStart, length: audioBytes };
    const length = Math.ceil((audioBytes * seconds * 1000) / durationMs);
    return { start: audioStart, length: Math.min(audioBytes, length) };
}

/**
 * Byte range of `seconds` from the middle of the compressed audio: the analysis needs a verse or a
 * chorus, and an intro is often quiet or without vocals. MP3 decoders find the next frame by itself.
 */
export function middleRange(
    fileSize: number,
    audioStart: number,
    durationMs: number,
    seconds = FRAGMENT_SECONDS
): { start: number; length: number } {
    const { length } = compressedRange(fileSize, audioStart, durationMs, seconds);
    const audioBytes = Math.max(0, fileSize - audioStart);
    return { start: audioStart + Math.floor((audioBytes - length) / 2), length };
}

export type WavLayout = {
    headerEnd: number;
    dataSize: number;
    byteRate: number;
    blockAlign: number;
};

/** Locates the fmt and data chunks of a RIFF/WAVE header. */
export function parseWavHeader(header: Uint8Array): WavLayout | null {
    if (header.length < 12 || ascii(header, 0, 4) !== "RIFF" || ascii(header, 8, 4) !== "WAVE")
        return null;
    let offset = 12;
    let byteRate = 0;
    let blockAlign = 1;
    while (offset + 8 <= header.length) {
        const id = ascii(header, offset, 4);
        const size = u32(header, offset + 4, true);
        if (id === "fmt ") {
            if (offset + 22 > header.length) return null; // fmt chunk cut off by the header read
            byteRate = u32(header, offset + 16, true);
            blockAlign = u16(header, offset + 20, true) || 1;
        } else if (id === "data") {
            return byteRate
                ? { headerEnd: offset + 8, dataSize: size, byteRate, blockAlign }
                : null;
        }
        offset += 8 + size + (size % 2);
    }
    return null;
}

/** Builds a valid shorter WAV: original header with patched sizes + the first `seconds` of PCM. */
export function wavFragment(header: Uint8Array, layout: WavLayout, pcm: Uint8Array): Uint8Array {
    const out = new Uint8Array(layout.headerEnd + pcm.length);
    out.set(header.subarray(0, layout.headerEnd), 0);
    out.set(pcm, layout.headerEnd);
    setU32(out, 4, out.length - 8, true);
    setU32(out, layout.headerEnd - 4, pcm.length, true);
    return out;
}

/** Offset into the data chunk of `length` PCM bytes from the middle, on a sample frame boundary. */
export function wavMiddleOffset(layout: WavLayout, length: number): number {
    const offset = Math.floor(Math.max(0, layout.dataSize - length) / 2);
    return offset - (offset % layout.blockAlign);
}

export function wavDataLength(layout: WavLayout, seconds = FRAGMENT_SECONDS): number {
    const wanted = layout.byteRate * seconds;
    const length = Math.min(layout.dataSize, wanted);
    return length - (length % layout.blockAlign);
}

/**
 * FLAC: keeps "fLaC" + STREAMINFO (marked as the last metadata block) and drops the other blocks
 * (cover art can be large). Returns the offset where audio frames start.
 */
export function flacLayout(
    header: Uint8Array
): { streamInfo: Uint8Array; audioStart: number } | null {
    if (ascii(header, 0, 4) !== "fLaC") return null;
    let offset = 4;
    let streamInfo: Uint8Array | null = null;
    for (;;) {
        if (offset + 4 > header.length) return null;
        const { isLast, type, length } = flacBlockHeader(header.subarray(offset, offset + 4));
        if (type === 0) {
            if (offset + 4 + length > header.length) return null;
            streamInfo = header.slice(offset, offset + 4 + length);
            streamInfo[0] = 0x80; // last-metadata-block flag, type 0
        }
        offset += 4 + length;
        if (isLast) break;
    }
    return streamInfo ? { streamInfo, audioStart: offset } : null;
}

/** A FLAC metadata block header: last-block flag, block type and body length. */
export function flacBlockHeader(header: Uint8Array): {
    isLast: boolean;
    type: number;
    length: number;
} {
    const first = u8(header, 0);
    return { isLast: (first & 0x80) !== 0, type: first & 0x7f, length: u24(header, 1) };
}

function crc8(bytes: Uint8Array, from: number, to: number): number {
    let crc = 0;
    for (const byte of bytes.subarray(from, to)) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++)
            crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
    return crc;
}

/** Frame/sample number of a FLAC frame header ("UTF-8"-coded) and the offset after it. */
function codedNumber(bytes: Uint8Array, at: number): { value: number; end: number } | null {
    const first = bytes[at];
    if (first === undefined) return null;
    let n = 0;
    while (n < 7 && first & (0x80 >> n)) n++;
    if (n === 1 || n === 7) return null;
    let value = n === 0 ? first : first & (0x7f >> n);
    for (let k = 1; k < n; k++) {
        const b = bytes[at + k];
        if (b === undefined || (b & 0xc0) !== 0x80) return null;
        value = value * 64 + (b & 0x3f);
    }
    return { value, end: at + Math.max(1, n) };
}

/** Number of the frame (fixed block size) or first sample (variable) if `at` is a frame header. */
function flacFrameNumber(
    audio: Uint8Array,
    at: number
): { number: number; variable: boolean } | null {
    // Sync code, block size/rate byte, channel byte and at least one coded-number byte.
    if (at + 4 >= audio.length) return null;
    if (u8(audio, at) !== 0xff || (u8(audio, at + 1) & 0xfe) !== 0xf8) return null;
    const blockCode = u8(audio, at + 2) >> 4;
    const rateCode = u8(audio, at + 2) & 0x0f;
    if (blockCode === 0 || rateCode === 0x0f || u8(audio, at + 3) & 0x01) return null;
    const coded = codedNumber(audio, at + 4);
    if (!coded) return null;
    let end = coded.end;
    if (blockCode === 6 || blockCode === 7) end += blockCode - 5;
    if (rateCode >= 12 && rateCode <= 14) end += rateCode === 12 ? 1 : 2;
    if (end >= audio.length || crc8(audio, at, end) !== audio[end]) return null;
    return { number: coded.value, variable: (u8(audio, at + 1) & 0x01) === 1 };
}

/**
 * A decodable FLAC file from the first `audio` bytes of a stream: a byte range ends inside a frame
 * and STREAMINFO still states the length of the whole track, which strict decoders (libsndfile)
 * reject. The incomplete last frame is dropped and the real sample count is written.
 */
export function flacFragment(streamInfo: Uint8Array, audio: Uint8Array): Uint8Array {
    for (let at = audio.length - 2; at > 0; at--) {
        const frame = flacFrameNumber(audio, at);
        if (!frame) continue;
        const maxBlockSize = u16(streamInfo, 4 + 2);
        const samples = frame.variable ? frame.number : frame.number * maxBlockSize;
        const info = streamInfo.slice();
        // Total samples: the low 36 bits of bytes 13–17 of the STREAMINFO body.
        info[4 + 13] = (u8(info, 4 + 13) & 0xf0) | (Math.floor(samples / 2 ** 32) & 0x0f);
        setU32(info, 4 + 14, samples >>> 0);
        return concatBytes(FLAC_MAGIC, info, audio.subarray(0, at));
    }
    return concatBytes(FLAC_MAGIC, streamInfo, audio);
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let offset = 0;
    for (const p of parts) {
        out.set(p, offset);
        offset += p.length;
    }
    return out;
}

export const FLAC_MAGIC = new Uint8Array([0x66, 0x4c, 0x61, 0x43]);
