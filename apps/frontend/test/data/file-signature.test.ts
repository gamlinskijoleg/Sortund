// Node APIs without @types/node in the app's tsconfig (see test/data/fake-sqlite.ts).
declare const __dirname: string;
const { readFileSync } = jest.requireActual<{ readFileSync: (path: string) => Uint8Array }>("fs");
const { join } = jest.requireActual<{ join: (...parts: string[]) => string }>("path");

/** In-memory files by URI, read through the subset of the expo-file-system API the code uses. */
const mockFiles = new Map<string, Uint8Array>();
jest.mock("expo-file-system", () => ({
    FileMode: { ReadOnly: "r" },
    File: jest.fn().mockImplementation((uri: string) => {
        const bytes = mockFiles.get(uri);
        return {
            exists: bytes !== undefined,
            size: bytes?.length ?? 0,
            open: () => {
                if (uri.includes("unreadable")) throw new Error("permission denied");
                const handle = {
                    offset: 0,
                    readBytesSync: (length: number) => {
                        const chunk = bytes!.slice(handle.offset, handle.offset + length);
                        handle.offset += chunk.length;
                        return chunk;
                    },
                    close: jest.fn(),
                };
                return handle;
            },
        };
    }),
}));
jest.mock("@/utils/logger", () => ({ log: { warn: jest.fn() } }));

// eslint-disable-next-line import/first
import { computeContentHash } from "../../src/data/file-signature";

const audio = (seed: number, length = 200_000) =>
    Uint8Array.from({ length }, (_, i) => (i * 31 + seed) % 251);

/** An ID3v2.4 tag of `bodyLength` bytes in front of the audio (size is "syncsafe": 7 bits a byte). */
function id3v2(bodyLength: number): Uint8Array {
    const size = [21, 14, 7, 0].map((shift) => (bodyLength >> shift) & 0x7f);
    return Uint8Array.from([0x49, 0x44, 0x33, 4, 0, 0, ...size, ...new Uint8Array(bodyLength)]);
}

/** An ID3v1 tag ("TAG" + 125 bytes) after the audio. */
const id3v1 = (title: string) =>
    Uint8Array.from([0x54, 0x41, 0x47, ...new TextEncoder().encode(title.padEnd(125, " "))]);

const concat = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));

function hashOf(bytes: Uint8Array, filename: string): string | undefined {
    const uri = `file:///music/${filename}`;
    mockFiles.set(uri, bytes);
    return computeContentHash(uri, filename);
}

describe("computeContentHash", () => {
    beforeEach(() => mockFiles.clear());

    it("matches MP3 copies whose tags differ", () => {
        const plain = hashOf(audio(1), "a.mp3");
        const tagged = hashOf(concat(id3v2(5000), audio(1), id3v1("Song")), "b.mp3");

        expect(plain).toMatch(/^mp3:200000:/);
        expect(tagged).toBe(plain);
    });

    it("tells different recordings apart", () => {
        expect(hashOf(audio(1), "a.mp3")).not.toBe(hashOf(audio(2), "b.mp3"));
    });

    it("tells apart recordings that share their beginning and end but not their length", () => {
        const long = audio(1, 300_000);
        expect(hashOf(audio(1, 299_000), "a.mp3")).not.toBe(hashOf(long, "b.mp3"));
    });

    it("skips the metadata blocks of a FLAC file", () => {
        const flac = new Uint8Array(readFileSync(join(__dirname, "../fixtures/tone.flac")));

        const hash = hashOf(flac, "tone.flac");

        expect(hash).toMatch(/^flac:\d+:/);
        expect(Number(hash!.split(":")[1])).toBeLessThan(flac.length);
    });

    it("uses the whole file for other formats", () => {
        expect(hashOf(audio(3, 5000), "a.ogg")).toMatch(/^ogg:5000:/);
    });

    it("gives no signature for a missing, empty or unreadable file", () => {
        expect(computeContentHash("file:///music/missing.mp3", "missing.mp3")).toBeUndefined();
        expect(hashOf(new Uint8Array(0), "empty.mp3")).toBeUndefined();
        expect(hashOf(audio(1), "unreadable.mp3")).toBeUndefined();
    });
});
