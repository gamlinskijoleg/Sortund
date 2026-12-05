/** Similar-tracks logic used by the similar screen (REQ 56–57). */
import { ApiError, NetworkError } from "../../src/api/client";
import type { MusicTrack } from "../../src/data/types";
import { similarCandidates, similarErrorKey, toSimilarTracks } from "../../src/library/similar";

jest.mock("@/utils/logger", () => ({
    log: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock("expo-secure-store", () => ({}));
jest.mock("expo-file-system", () => ({}));

function track(assetId: string, fingerprint?: string): MusicTrack {
    return {
        assetId,
        title: assetId,
        artist: "A",
        duration: 100,
        sourceUri: `file://${assetId}`,
        color: "#000",
        fingerprint,
    };
}

describe("similarCandidates", () => {
    it("skips the source, its duplicates, unanalysed tracks and repeated fingerprints", () => {
        const lib = [
            track("src", "fs"),
            track("dup", "fs"),
            track("none"),
            track("a", "f1"),
            track("a2", "f1"),
            track("b", "f2"),
        ];
        const map = similarCandidates(lib, "src", "fs");
        expect([...map.keys()]).toEqual(["f1", "f2"]);
        expect(map.get("f1")?.assetId).toBe("a");
    });

    it("is empty when nothing else is analysed", () => {
        expect(similarCandidates([track("src", "fs"), track("x")], "src", "fs").size).toBe(0);
    });
});

describe("toSimilarTracks", () => {
    it("maps scores to tracks and drops fingerprints no longer in the library", () => {
        const map = similarCandidates([track("a", "f1")], "s", "fs");
        expect(
            toSimilarTracks(
                [
                    { fingerprint: "f1", score: 0.9 },
                    { fingerprint: "gone", score: 0.8 },
                ],
                map
            )
        ).toEqual([{ track: map.get("f1"), score: 0.9 }]);
    });
});

describe("similarErrorKey", () => {
    it("shows the connection message offline and a generic one otherwise", () => {
        expect(similarErrorKey(new NetworkError("offline"))).toBe("auth.network");
        expect(similarErrorKey(new ApiError("The track has not been analysed yet", 404, {}))).toBe(
            "similar.failed"
        );
    });
});
