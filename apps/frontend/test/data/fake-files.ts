/**
 * In-memory files behind the subset of the expo-file-system API that reads audio headers. Use it with
 * `jest.mock("expo-file-system", () => jest.requireActual<object>("./fake-files"))`.
 */
export const fakeFiles = new Map<string, Uint8Array>();

export const FileMode = { ReadOnly: "r" };

export class File {
    private readonly bytes: Uint8Array | undefined;

    constructor(private readonly uri: string) {
        this.bytes = fakeFiles.get(uri);
    }

    get exists() {
        return this.bytes !== undefined;
    }

    get size() {
        return this.bytes?.length ?? 0;
    }

    open() {
        if (this.uri.includes("unreadable")) throw new Error("permission denied");
        const bytes = this.bytes!;
        const handle = {
            offset: 0,
            readBytesSync: (length: number) => {
                const chunk = bytes.slice(handle.offset, handle.offset + length);
                handle.offset += chunk.length;
                return chunk;
            },
            close: () => undefined,
        };
        return handle;
    }
}
