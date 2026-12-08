import {
    cacheDirectoryUri,
    moveToArtworkDirectory,
    saveArtworkFromBase64,
} from "@/utils/file-utils";
import { log } from "@/utils/logger";

const mockFs: {
    existing: Set<string>;
    failMove: boolean;
    failWrite: boolean;
    files: { writeSync: jest.Mock }[];
    dirs: { create: jest.Mock }[];
} = { existing: new Set(), failMove: false, failWrite: false, files: [], dirs: [] };

jest.mock("expo-file-system", () => {
    const pathOf = (parent: string | { uri: string }, name?: string) => {
        const base = typeof parent === "string" ? parent : parent.uri;
        return name ? `${base.replace(/\/$/, "")}/${name}` : base;
    };
    return {
        Paths: {
            cache: { uri: "file:///data/app/cache" },
            document: { uri: "file:///data/app/files/" },
        },
        Directory: jest
            .fn()
            .mockImplementation((parent: string | { uri: string }, name?: string) => {
                const dir = { uri: pathOf(parent, name), exists: false, create: jest.fn() };
                mockFs.dirs.push(dir);
                return dir;
            }),
        File: jest.fn().mockImplementation((parent: string | { uri: string }, name?: string) => {
            const file = {
                uri: pathOf(parent, name),
                exists: mockFs.existing.has(pathOf(parent, name)),
                writeSync: jest.fn(() => {
                    if (mockFs.failWrite) throw new Error("Write failed");
                }),
                moveSync: jest.fn((dir: { uri: string }) => {
                    if (mockFs.failMove) throw new Error("move failed");
                    file.uri = pathOf(dir, file.uri.split("/").pop());
                }),
            };
            mockFs.files.push(file);
            return file;
        }),
    };
});

jest.mock("@/utils/logger", () => ({ log: { warn: jest.fn() } }));

const PNG =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

describe("file-utils", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockFs.existing.clear();
        mockFs.failMove = false;
        mockFs.failWrite = false;
        mockFs.files = [];
        mockFs.dirs = [];
    });

    describe("saveArtworkFromBase64", () => {
        it("stores artwork in the persistent document directory, not in the cache", () => {
            const result = saveArtworkFromBase64(PNG, "test-asset-123");

            expect(result).toBe("file:///data/app/files/artwork/cover_test-asset-123.jpg");
            expect(mockFs.files[0]?.writeSync).toHaveBeenCalledWith(
                expect.stringMatching(/^iVBOR/),
                {
                    encoding: "base64",
                }
            );
        });

        it("creates the artwork directory with its parents", () => {
            saveArtworkFromBase64(PNG, "x");
            expect(mockFs.dirs[0]?.create).toHaveBeenCalledWith({ intermediates: true });
        });

        it("logs a warning and returns null if an error occurs", () => {
            mockFs.failWrite = true;

            expect(saveArtworkFromBase64("data:image/png;base64,invalid")).toBeNull();
            expect(log.warn).toHaveBeenCalledWith(
                "Failed to save base64 artwork string to file",
                expect.any(Error)
            );
        });
    });

    describe("cacheDirectoryUri", () => {
        it("ends with a slash, so it only matches files inside the cache directory", () => {
            expect(cacheDirectoryUri()).toBe("file:///data/app/cache/");
        });
    });

    describe("moveToArtworkDirectory", () => {
        const cached = "file:///data/app/cache/artwork/cover_1.png";

        it("moves an existing file and returns its new URI", () => {
            mockFs.existing.add(cached);
            expect(moveToArtworkDirectory(cached)).toBe(
                "file:///data/app/files/artwork/cover_1.png"
            );
        });

        it("returns null for a file the system has deleted", () => {
            expect(moveToArtworkDirectory(cached)).toBeNull();
        });

        it("throws when an existing file cannot be moved (it is retried later)", () => {
            mockFs.existing.add(cached);
            mockFs.failMove = true;
            expect(() => moveToArtworkDirectory(cached)).toThrow("move failed");
        });
    });
});
