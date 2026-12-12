import type { Playlist } from "../../src/data/types";

// In-memory stand-in for the SQLite layer.
let mockRows: Playlist[] = [];
const mockSave = jest.fn((p: Playlist) => {
    mockRows = [...mockRows.filter((x) => x.id !== p.id), p];
});
jest.mock("../../src/data/db", () => ({
    getPlaylists: () => mockRows.map((p) => ({ ...p, trackIds: [...p.trackIds] })),
    savePlaylist: (p: Playlist) => mockSave(p),
    markPlaylistDeleted: jest.fn(),
    setPlaylistCover: (id: string, coverUri: string | null) => {
        mockRows = mockRows.map((p) =>
            p.id === id ? { ...p, coverUri: coverUri ?? undefined } : p
        );
    },
}));
jest.mock("expo-crypto", () => ({ randomUUID: () => "new-id" }));

// eslint-disable-next-line import/first
import { usePlaylistStore } from "../../src/store/usePlaylistStore";

const playlist = (extra: Partial<Playlist> = {}): Playlist => ({
    id: "p1",
    name: "Road",
    isSmart: false,
    trackIds: ["a", "b"],
    createdAt: 1,
    updatedAt: 1,
    ...extra,
});

beforeEach(() => {
    mockRows = [playlist()];
    mockSave.mockClear();
    usePlaylistStore.getState().load();
});

describe("usePlaylistStore: no-op edits are not written", () => {
    // A write bumps updatedAt, which wins "last write wins" sync against real edits elsewhere.
    it("does not save when every added track is already in the playlist", () => {
        usePlaylistStore.getState().addTracks("p1", ["a", "b"]);
        expect(mockSave).not.toHaveBeenCalled();
    });

    it("saves only the new tracks when some are new", () => {
        usePlaylistStore.getState().addTracks("p1", ["b", "c"]);
        expect(mockSave).toHaveBeenCalledTimes(1);
        expect(mockSave.mock.calls[0]![0].trackIds).toEqual(["a", "b", "c"]);
    });

    it("does not save a rename to the same name", () => {
        usePlaylistStore.getState().update("p1", { name: "Road" });
        expect(mockSave).not.toHaveBeenCalled();
    });

    it("saves a real rename", () => {
        usePlaylistStore.getState().update("p1", { name: "Trip" });
        expect(mockSave).toHaveBeenCalledTimes(1);
        expect(usePlaylistStore.getState().playlists[0]!.name).toBe("Trip");
    });
});

describe("usePlaylistStore: covers", () => {
    it("sets a cover without a synchronised write", () => {
        usePlaylistStore.getState().setCover("p1", "file:///covers/p1_1.jpg");

        expect(mockSave).not.toHaveBeenCalled();
        expect(usePlaylistStore.getState().playlists[0]!.coverUri).toBe("file:///covers/p1_1.jpg");

        usePlaylistStore.getState().setCover("p1", null);
        expect(usePlaylistStore.getState().playlists[0]!.coverUri).toBeUndefined();
    });
});
