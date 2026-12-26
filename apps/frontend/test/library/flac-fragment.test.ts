import { File } from "expo-file-system";
import { FLAC_MAGIC, concatBytes, flacFragment } from "../../src/analysis/fragment";
import { readFlacLayout } from "../../src/analysis/fragment-io";
import { fakeFiles } from "../data/fake-files";

jest.mock("expo-file-system", () => jest.requireActual<object>("../data/fake-files"));

// Node APIs without @types/node in the app's tsconfig (see test/data/fake-sqlite.ts).
declare const __dirname: string;
const { readFileSync } = jest.requireActual<{ readFileSync: (path: string) => Uint8Array }>("fs");
const { join } = jest.requireActual<{ join: (...parts: string[]) => string }>("path");

// 2 s, 8 kHz mono, 16-bit, with a VORBIS_COMMENT block (tags) after STREAMINFO.
const file = new Uint8Array(readFileSync(join(__dirname, "../fixtures/tone.flac")));

function layoutOf(bytes: Uint8Array) {
    fakeFiles.set("file:///track.flac", bytes);
    return readFlacLayout(new File("file:///track.flac"));
}
const layout = layoutOf(file)!;

const totalSamples = (bytes: Uint8Array) => {
    // fLaC (4) + block header (4) + STREAMINFO bytes 13..17 hold the 36-bit total.
    const o = 4 + 4 + 13;
    return (
        (bytes[o]! & 0x0f) * 2 ** 32 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(o + 1)
    );
};
const maxBlockSize = (bytes: Uint8Array) => (bytes[4 + 4 + 2]! << 8) | bytes[4 + 4 + 3]!;

describe("readFlacLayout", () => {
    it("finds where the audio starts and keeps only STREAMINFO", () => {
        const streamInfo = new Uint8Array(4 + 34);
        streamInfo[0] = 0x00;
        streamInfo[3] = 34;
        const picture = new Uint8Array(4 + 10);
        picture[0] = 0x80 | 6;
        picture[3] = 10;
        const bytes = concatBytes(
            new Uint8Array([0x66, 0x4c, 0x61, 0x43]),
            streamInfo,
            picture,
            new Uint8Array([0xff, 0xf8])
        );
        const found = layoutOf(bytes)!;
        expect(found.audioStart).toBe(4 + 38 + 14);
        expect(found.streamInfo[0]).toBe(0x80);
        expect(found.streamInfo.length).toBe(38);
    });

    it("refuses a file that is not FLAC or ends inside the metadata", () => {
        expect(layoutOf(new Uint8Array([1, 2, 3, 4]))).toBeNull();
        expect(layoutOf(file.subarray(0, 20))).toBeNull();
    });
});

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
