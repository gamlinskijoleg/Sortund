import type { MusicTrack } from "../../src/data/types";
import {
    libraryDistribution,
    periodStart,
    pickDecade,
    summarizeListening,
} from "../../src/library/stats";

const track = (id: string, extra: Partial<MusicTrack> = {}): MusicTrack => ({
    assetId: id,
    title: `Track ${id}`,
    artist: "Artist",
    duration: 1000,
    sourceUri: `file://${id}`,
    color: "#000",
    ...extra,
});

describe("libraryDistribution (REQ 61)", () => {
    it("counts tracks per value, puts unanalysed ones under the given label and keeps the top N", () => {
        const tracks = [
            track("1", { genre: "rock" }),
            track("2", { genre: "rock" }),
            track("3", { genre: "jazz" }),
            track("4"),
            track("5", { genre: "pop" }),
        ];
        expect(libraryDistribution(tracks, (t) => t.genre, "?", 3)).toEqual([
            { label: "rock", value: 2 },
            { label: "?", value: 1 },
            { label: "jazz", value: 1 },
        ]);
    });

    it("groups by decade of the release year", () => {
        const tracks = [track("1", { year: 1994 }), track("2", { date: "1999-05-01" })];
        expect(libraryDistribution(tracks, pickDecade, "?")).toEqual([
            { label: "1990s", value: 2 },
        ]);
    });
});

describe("summarizeListening (REQ 63)", () => {
    const tracks = [
        track("a", { artist: "X", genre: "rock" }),
        track("b", { artist: "X", genre: "jazz" }),
        track("c", { artist: "Y" }),
    ];

    it("totals all listens and ranks tracks by plays, artists and genres by time", () => {
        const summary = summarizeListening(
            [
                { assetId: "a", plays: 1, totalMs: 300_000 },
                { assetId: "b", plays: 3, totalMs: 100_000 },
                { assetId: "c", plays: 3, totalMs: 200_000 },
            ],
            tracks
        );
        expect(summary.totalMs).toBe(600_000);
        expect(summary.plays).toBe(7);
        expect(summary.topTracks.map((x) => x.track.assetId)).toEqual(["c", "b", "a"]);
        expect(summary.topArtists).toEqual([
            { label: "X", value: 400_000 },
            { label: "Y", value: 200_000 },
        ]);
        expect(summary.topGenres).toEqual([
            { label: "rock", value: 300_000 },
            { label: "jazz", value: 100_000 },
        ]);
    });

    it("counts listens of deleted tracks in the totals but not in the rankings", () => {
        const summary = summarizeListening(
            [{ assetId: "gone", plays: 2, totalMs: 60_000 }],
            tracks
        );
        expect(summary.plays).toBe(2);
        expect(summary.totalMs).toBe(60_000);
        expect(summary.topTracks).toEqual([]);
        expect(summary.topArtists).toEqual([]);
    });
});

describe("periodStart", () => {
    const now = 1_000_000_000_000;
    it("returns the start of the last 7 / 30 days, or 0 for all time", () => {
        expect(periodStart("week", now)).toBe(now - 7 * 86_400_000);
        expect(periodStart("month", now)).toBe(now - 30 * 86_400_000);
        expect(periodStart("all", now)).toBe(0);
    });
});
