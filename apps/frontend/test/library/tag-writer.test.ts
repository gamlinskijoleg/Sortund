import type { MusicTrack } from "../../src/data/types";
import { readId3Text } from "../../src/library/id3";
import { ensureWriteAccess, shareTaggedCopy, writeTagsToFile } from "../../src/library/tag-writer";
import { shareAsync } from "expo-sharing";

const mockFs = {
    files: new Map<string, Uint8Array>(),
    readOnly: new Set<string>(),
};

jest.mock("expo-file-system", () => {
    const pathOf = (parent: string | { uri: string }, name?: string) => {
        const base = typeof parent === "string" ? parent : parent.uri;
        return name ? `${base.replace(/\/$/, "")}/${name}` : base;
    };
    class File {
        uri: string;
        constructor(parent: string | { uri: string }, name?: string) {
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
            // Android's java.net.URI rejects unencoded brackets and URI delimiters in path.
            if (/[[\]#?{}^`\\<>|"]/.test(this.uri)) {
                throw new Error(
                    `java.lang.IllegalArgumentException: Illegal character in path: ${this.uri}`
                );
            }
            mockFs.files.set(this.uri, new Uint8Array());
        }
        delete() {
            mockFs.files.delete(this.uri);
        }
    }
    return {
        File,
        Directory: jest
            .fn()
            .mockImplementation((parent: string | { uri: string }, name?: string) => ({
                uri: pathOf(parent, name),
                exists: true,
            })),
        Paths: { cache: { uri: "file:///data/app/cache/" } },
    };
});
jest.mock("expo-sharing", () => ({ shareAsync: jest.fn(() => Promise.resolve()) }));

const mockMediaWrite = {
    hasWriteAccess: jest.fn(() => false),
    requestWriteAccess: jest.fn(() => Promise.resolve(true)),
    writeFromFile: jest.fn((_id: string, uri: string) => {
        mockFs.files.set(URI, mockFs.files.get(uri)!);
        return Promise.resolve();
    }),
};
let mockMediaWriteAvailable = false;
jest.mock("../../src/library/media-write", () => ({
    getMediaWrite: () => (mockMediaWriteAvailable ? mockMediaWrite : null),
}));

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
    mockMediaWriteAvailable = false;
    jest.clearAllMocks();
    mockMediaWrite.hasWriteAccess.mockReturnValue(false);
    mockMediaWrite.requestWriteAccess.mockResolvedValue(true);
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

    it("rewrites another app's file through MediaStore once the user allows it", async () => {
        mockFs.readOnly.add(URI);
        mockMediaWriteAvailable = true;

        expect(await writeTagsToFile(track())).toEqual({ kind: "written" });

        expect(mockMediaWrite.requestWriteAccess).toHaveBeenCalledWith(["1"]);
        expect(mockMediaWrite.writeFromFile).toHaveBeenCalledWith(
            "1",
            "file:///data/app/cache/tagged/My Song.mp3"
        );
        expect(readId3Text(mockFs.files.get(URI)!).TIT2).toBe("Song");
        expect(mockFs.files.has("file:///data/app/cache/tagged/My Song.mp3")).toBe(false);
    });

    it("leaves the file alone and skips the cache when the user refuses", async () => {
        mockFs.readOnly.add(URI);
        mockMediaWriteAvailable = true;
        mockMediaWrite.requestWriteAccess.mockResolvedValue(false);

        expect(await writeTagsToFile(track())).toEqual({ kind: "denied" });
        expect(mockMediaWrite.writeFromFile).not.toHaveBeenCalled();
        expect(mockFs.files.get(URI)).toBe(AUDIO);
        expect(mockFs.files.has("file:///data/app/cache/tagged/My Song.mp3")).toBe(false);
    });

    it("removes the temporary cache file if MediaStore write fails", async () => {
        mockFs.readOnly.add(URI);
        mockMediaWriteAvailable = true;
        mockMediaWrite.writeFromFile.mockRejectedValueOnce(new Error("disk full"));

        await expect(writeTagsToFile(track())).rejects.toThrow("disk full");
        expect(mockFs.files.has("file:///data/app/cache/tagged/My Song.mp3")).toBe(false);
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

    it("sanitizes brackets and URI-illegal characters in cache filenames", async () => {
        mockFs.readOnly.add(URI);
        mockMediaWriteAvailable = true;

        const outcome = await writeTagsToFile(
            track({ filename: "Darling In The Franxx - [ Torikago ] #1?.AMV.mp3" })
        );

        expect(outcome).toEqual({ kind: "written" });
        expect(mockMediaWrite.writeFromFile).toHaveBeenCalledTimes(1);
        const tempUri = mockMediaWrite.writeFromFile.mock.calls[0]?.[1];
        expect(tempUri).toBeDefined();
        expect(tempUri).not.toMatch(/[[\]#?]/);
        expect(readId3Text(mockFs.files.get(URI)!).TIT2).toBe("Song");
    });
});

describe("ensureWriteAccess", () => {
    it("asks only when the app has no access yet", async () => {
        expect(await ensureWriteAccess(track())).toBe("unavailable");

        mockMediaWriteAvailable = true;
        mockMediaWrite.hasWriteAccess.mockReturnValue(true);
        expect(await ensureWriteAccess(track())).toBe("granted");
        expect(mockMediaWrite.requestWriteAccess).not.toHaveBeenCalled();

        mockMediaWrite.hasWriteAccess.mockReturnValue(false);
        mockMediaWrite.requestWriteAccess.mockResolvedValue(false);
        expect(await ensureWriteAccess(track())).toBe("denied");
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
