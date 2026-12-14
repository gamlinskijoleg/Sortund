import { cleanupCache, saveArtworkFromBase64 } from "@/utils/file-utils";
import { log } from "@/utils/logger";

const mockFs: {
    failWrite: boolean;
    existingDirs: Set<string>;
    failingDeleteDirs: Set<string>;
    files: { writeSync: jest.Mock }[];
    dirs: { uri: string; create: jest.Mock; delete: jest.Mock }[];
} = {
    failWrite: false,
    existingDirs: new Set(),
    failingDeleteDirs: new Set(),
    files: [],
    dirs: [],
};

jest.mock("expo-file-system", () => {
    const pathOf = (parent: string | { uri: string }, name?: string) => {
        const base = typeof parent === "string" ? parent : parent.uri;
        return name ? `${base.replace(/\/$/, "")}/${name}` : base;
    };
    return {
        Paths: {
            document: { uri: "file:///data/app/files/" },
            cache: { uri: "file:///data/app/cache/" },
        },
        Directory: jest
            .fn()
            .mockImplementation((parent: string | { uri: string }, name?: string) => {
                const uri = pathOf(parent, name);
                const dir = {
                    uri,
                    get exists() {
                        return mockFs.existingDirs.has(uri);
                    },
                    create: jest.fn(),
                    delete: jest.fn(() => {
                        if (mockFs.failingDeleteDirs.has(uri)) throw new Error("Delete failed");
                        mockFs.existingDirs.delete(uri);
                    }),
                };
                mockFs.dirs.push(dir);
                return dir;
            }),
        File: jest.fn().mockImplementation((parent: string | { uri: string }, name?: string) => {
            const file = {
                uri: pathOf(parent, name),
                writeSync: jest.fn(() => {
                    if (mockFs.failWrite) throw new Error("Write failed");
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
        mockFs.failWrite = false;
        mockFs.existingDirs.clear();
        mockFs.failingDeleteDirs.clear();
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

    describe("cleanupCache", () => {
        it("deletes existing ephemeral cache directories and skips missing ones", () => {
            mockFs.existingDirs.add("file:///data/app/cache/fragments");
            mockFs.existingDirs.add("file:///data/app/cache/updates");

            cleanupCache();

            const deleted = mockFs.dirs.filter((d) => d.delete.mock.calls.length > 0);
            expect(deleted.map((d) => d.uri)).toEqual([
                "file:///data/app/cache/fragments",
                "file:///data/app/cache/updates",
            ]);
        });

        it("keeps cleaning remaining directories when deleting one fails", () => {
            mockFs.existingDirs.add("file:///data/app/cache/fragments");
            mockFs.existingDirs.add("file:///data/app/cache/tagged");
            mockFs.existingDirs.add("file:///data/app/cache/updates");
            mockFs.failingDeleteDirs.add("file:///data/app/cache/tagged");

            cleanupCache();

            expect(mockFs.existingDirs.has("file:///data/app/cache/fragments")).toBe(false);
            expect(mockFs.existingDirs.has("file:///data/app/cache/updates")).toBe(false);
            expect(log.warn).toHaveBeenCalledWith(
                "Failed to clean cache directory tagged",
                expect.any(Error)
            );
        });
    });
});
