import type { MusicTrack } from "../../src/data/types";
import { readId3Text } from "../../src/library/id3";

const mockFs = {
    files: new Map<string, Uint8Array>(),
    readOnly: new Set<string>(),
};

jest.mock("expo-file-system", () => {
    const pathOf = (parent: unknown, name?: string) => {
        const base = typeof parent === "string" ? parent : (parent as { uri: string }).uri;
        return name ? `${base.replace(/\/$/, "")}/${name}` : base;
    };
    class File {
        uri: string;
        constructor(parent: unknown, name?: string) {
            this.uri = pathOf(parent, name);
        }
        bytes() {
            return Promise.resolve(mockFs.files.get(this.uri)!);
        }
        write(bytes: Uint8Array) {
            if (mockFs.readOnly.has(this.uri)) return Promise.reject(new Error("no permission"));
            mockFs.files.set(this.uri, bytes);
            return Promise.resolve();
        }
        create() {
            mockFs.files.set(this.uri, new Uint8Array());
        }
    }
    return {
        File,
        Directory: jest.fn().mockImplementation((parent: unknown, name?: string) => ({
            uri: pathOf(parent, name),
            exists: true,
        })),
        Paths: { cache: { uri: "file:///data/app/cache/" } },
    };
});
jest.mock("expo-sharing", () => ({ shareAsync: jest.fn(() => Promise.resolve()) }));

// eslint-disable-next-line import/first
import { shareTaggedCopy, writeTagsToFile } from "../../src/library/tag-writer";
// eslint-disable-next-line import/first
import { shareAsync } from "expo-sharing";

const AUDIO = new Uint8Array([0xff, 0xfb, 0x90, 0x00, 1, 2, 3]);
const URI = "file:///storage/emulated/0/Music/My%20Song.mp3";

function track(over: Partial<MusicTrack> = {}): MusicTrack {
    return {
        assetId: "1",
        sourceUri: URI,
        filename: "My Song.mp3",
        title: "Song",
        artist: "Queen",
        color: "c",
        duration: 1000,
        year: 1977,
        ...over,
    };
}

beforeEach(() => {
    mockFs.files.clear();
    mockFs.readOnly.clear();
    mockFs.files.set(URI, AUDIO);
});

describe("writeTagsToFile", () => {
    it("writes the tags into the file when it may be changed", async () => {
        expect(await writeTagsToFile(track())).toEqual({ kind: "written" });
        expect(readId3Text(mockFs.files.get(URI)!)).toMatchObject({
            TIT2: "Song",
            TPE1: "Queen",
            TYER: "1977",
        });
    });

    it("does not write a placeholder for a missing artist", async () => {
        await writeTagsToFile(track({ artist: "" }));
        expect(readId3Text(mockFs.files.get(URI)!)).not.toHaveProperty("TPE1");
    });

    it("creates a tagged copy in the cache when the file may not be changed", async () => {
        mockFs.readOnly.add(URI);

        const outcome = await writeTagsToFile(track());

        const copy = "file:///data/app/cache/tagged/My Song.mp3";
        expect(outcome).toEqual({ kind: "copy", uri: copy });
        expect(mockFs.files.get(URI)).toBe(AUDIO);
        expect(readId3Text(mockFs.files.get(copy)!).TIT2).toBe("Song");
        expect(shareAsync).not.toHaveBeenCalled();
    });

    it("supports MP3 files only, also for tracks scanned without a file name", async () => {
        expect(await writeTagsToFile(track({ filename: "a.flac" }))).toEqual({
            kind: "unsupported",
        });
        expect(await writeTagsToFile(track({ filename: undefined }))).toEqual({ kind: "written" });
    });
});

describe("shareTaggedCopy", () => {
    it("shares the copy as audio", async () => {
        await shareTaggedCopy("file:///data/app/cache/tagged/My%20Song.mp3");
        expect(shareAsync).toHaveBeenCalledWith("file:///data/app/cache/tagged/My%20Song.mp3", {
            mimeType: "audio/mpeg",
            dialogTitle: "My Song.mp3",
        });
    });
});
