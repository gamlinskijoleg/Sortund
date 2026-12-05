import { FLAC_MAGIC, flacFragment, flacLayout } from "../../src/analysis/fragment";

// Node APIs without @types/node in the app's tsconfig (see test/data/fake-sqlite.ts).
declare const __dirname: string;
const { readFileSync } = jest.requireActual<{ readFileSync: (path: string) => Uint8Array }>("fs");
const { join } = jest.requireActual<{ join: (...parts: string[]) => string }>("path");

// 2 s, 8 kHz mono, 16-bit, with a VORBIS_COMMENT block (tags) after STREAMINFO.
const file = new Uint8Array(readFileSync(join(__dirname, "../fixtures/tone.flac")));
const layout = flacLayout(file)!;

const totalSamples = (bytes: Uint8Array) => {
    // fLaC (4) + block header (4) + STREAMINFO bytes 13..17 hold the 36-bit total.
    const o = 4 + 4 + 13;
    return (
        (bytes[o]! & 0x0f) * 2 ** 32 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(o + 1)
    );
};
const maxBlockSize = (bytes: Uint8Array) => (bytes[4 + 4 + 2]! << 8) | bytes[4 + 4 + 3]!;

describe("flacFragment", () => {
    it("cuts a byte range at a frame boundary and states the real sample count", () => {
        const audio = file.subarray(layout.audioStart);
        const half = audio.subarray(0, Math.floor(audio.length / 2));
        const fragment = flacFragment(layout.streamInfo, half);

        const header = 4 + layout.streamInfo.length;
        expect([...fragment.subarray(0, 4)]).toEqual([...FLAC_MAGIC]);
        expect(fragment[4]! & 0x80).toBe(0x80); // STREAMINFO is the last metadata block
        // The incomplete last frame is dropped: what follows the header ends right before a frame.
        const kept = fragment.length - header;
        expect(kept).toBeLessThan(half.length);
        expect(half[kept]).toBe(0xff);
        expect(half[kept + 1]! & 0xfe).toBe(0xf8);
        // The whole track has 16000 samples; the fragment states only what it contains.
        expect(totalSamples(file.subarray(0, 4 + layout.streamInfo.length))).toBe(16000);
        const samples = totalSamples(fragment);
        expect(samples).toBeGreaterThan(0);
        expect(samples).toBeLessThan(16000);
        expect(samples % maxBlockSize(fragment)).toBe(0);
    });

    it("keeps a stream without any complete frame unchanged", () => {
        const tiny = file.subarray(layout.audioStart, layout.audioStart + 3);
        const fragment = flacFragment(layout.streamInfo, tiny);
        expect(fragment.length).toBe(4 + layout.streamInfo.length + 3);
    });
});
