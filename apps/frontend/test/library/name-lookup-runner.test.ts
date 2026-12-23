import type { PendingNameLookup } from "../../src/data/db";
import type { MusicTrack } from "../../src/data/types";
import { runNameLookups } from "../../src/library/name-lookup-runner";

let mockSignedIn = true;
let mockPending: PendingNameLookup[] = [];
const mockTracks = new Map<string, MusicTrack>();
const mockUpdate = jest.fn((assetId: string, changes: Partial<MusicTrack>) => {
    // An updated track no longer waits for the check, like the real query.
    if ("nameLookup" in changes) mockPending = mockPending.filter((p) => p.assetId !== assetId);
});
const mockNames = jest.fn<Promise<unknown>, [unknown[]]>();
const mockRefresh = jest.fn<undefined, [string[]]>();

jest.mock("../../src/api/client", () => ({ hasSession: () => mockSignedIn }));
jest.mock("../../src/api/endpoints", () => ({
    analysisApi: { names: (items: unknown[]) => mockNames(items) },
}));
jest.mock("../../src/data/db", () => ({
    getPendingNameLookups: (limit: number) => mockPending.slice(0, limit),
    getTrack: (id: string) => mockTracks.get(id) ?? null,
    updateTrack: (id: string, changes: Partial<MusicTrack>) => mockUpdate(id, changes),
}));
jest.mock("../../src/data/music", () => ({ refreshTracks: (ids: string[]) => mockRefresh(ids) }));
jest.mock("../../src/store/useLibraryStore", () => ({
    useLibraryStore: { getState: () => ({ allTracks: [...mockTracks.values()] }) },
}));
jest.mock("@/utils/logger", () => ({ log: { warn: jest.fn() } }));

function waiting(assetId: string, query: string, track: Partial<MusicTrack> = {}) {
    mockTracks.set(assetId, {
        assetId,
        sourceUri: `file:///${assetId}.mp3`,
        title: query,
        artist: "",
        duration: 1,
        color: "c",
        ...track,
    });
    mockPending.push({ assetId, title: query, artist: "", lookup: { query } });
}

const answer = (artist: string, title: string) => ({ artist, title, source: "ytmusic" });

beforeEach(() => {
    mockSignedIn = true;
    mockPending = [];
    mockTracks.clear();
    jest.clearAllMocks();
});

describe("runNameLookups", () => {
    it("applies the catalogue's split and reloads the changed tracks", async () => {
        waiting("1", "Cannibal Corpse Encased in Concrete");
        mockNames.mockResolvedValue({
            results: [answer("Cannibal Corpse", "Encased in Concrete")],
        });

        await runNameLookups();

        expect(mockUpdate).toHaveBeenCalledWith("1", {
            nameLookup: undefined,
            artist: "Cannibal Corpse",
            title: "Encased in Concrete",
        });
        expect(mockRefresh).toHaveBeenCalledWith(["1"]);
    });

    it("only clears the request of a track analysed or edited by hand meanwhile", async () => {
        waiting("analysed", "Some Name Here", { isAnalyzed: true });
        waiting("edited", "Other Name Here", { userEdited: ["artist"] });
        mockNames.mockResolvedValue({ results: [answer("A", "B"), answer("C", "D")] });

        await runNameLookups();

        expect(mockUpdate).toHaveBeenCalledWith("analysed", { nameLookup: undefined });
        expect(mockUpdate).toHaveBeenCalledWith("edited", { nameLookup: undefined });
        expect(mockRefresh).not.toHaveBeenCalled();
    });

    it("asks in batches of 50 (one catalogue round on the server) until nothing waits", async () => {
        for (let i = 0; i < 120; i++) waiting(String(i), `Name number ${i}`);
        mockNames.mockImplementation((items: unknown[]) =>
            Promise.resolve({
                results: items.map(() => ({ artist: null, title: null, source: null })),
            })
        );

        await runNameLookups();

        expect(mockNames.mock.calls.map(([items]: [unknown[]]) => items.length)).toEqual([
            50, 50, 20,
        ]);
        expect(mockPending).toEqual([]);
    });

    it("does nothing when signed out", async () => {
        mockSignedIn = false;
        waiting("1", "Name");

        await runNameLookups();

        expect(mockNames).not.toHaveBeenCalled();
    });

    it("keeps the requests when the server cannot be reached, to ask again later", async () => {
        waiting("1", "Name");
        mockNames.mockRejectedValue(new Error("offline"));

        await runNameLookups();

        expect(mockUpdate).not.toHaveBeenCalled();
        expect(mockPending).toHaveLength(1);
    });
});
