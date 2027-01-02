import type { AnalysisResult } from "../../src/api/endpoints";
import type { MusicTrack } from "../../src/data/types";
import { getTrack, initDatabase, upsertScannedTracksAsync, updateTrack } from "../../src/data/db";
import { applyAnalysisResult, saveTrackEdits, toggleFavourite } from "../../src/data/library";

jest.mock("expo-sqlite", () => jest.requireActual<object>("./fake-sqlite"));
jest.mock("@/utils/logger", () => ({
    log: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock("../../src/data/music", () => ({ refreshLibrary: jest.fn(), refreshTracks: jest.fn() }));
jest.mock("../../src/api/client", () => ({ hasSession: () => true }));
jest.mock("../../src/api/endpoints", () => ({ correctionsApi: { create: jest.fn() } }));

const { rawDb } = jest.requireMock<typeof import("./fake-sqlite")>("expo-sqlite");
const { correctionsApi } = jest.requireMock<{
    correctionsApi: { create: jest.Mock<Promise<{ id: string }>> };
}>("../../src/api/endpoints");

const { analysisResultSchema } =
    jest.requireActual<typeof import("../../src/api/endpoints")>("../../src/api/endpoints");

function result(over: Partial<AnalysisResult>): AnalysisResult {
    return analysisResultSchema.parse({
        title: "Recognised",
        artist: "Recognised artist",
        album: null,
        year: null,
        date: null,
        genre: "rock",
        mood: "calm",
        bpm: null,
        key: null,
        language: null,
        vocal: null,
        lyrics: null,
        lyrics_source: null,
        metadata_source: "File name",
        fingerprint: "fp",
        model_version: "v1",
        artwork: null,
        tags: [],
        themes: [],
        instruments: [],
        ...over,
    });
}

async function addTrack(over: Partial<MusicTrack> = {}): Promise<MusicTrack> {
    await upsertScannedTracksAsync([
        {
            assetId: "1",
            sourceUri: "file:///storage/emulated/0/Music/1.mp3",
            filename: "1.mp3",
            title: "Song",
            artist: "Queen",
            duration: 1000,
            ...over,
        },
    ]);
    return getTrack("1")!;
}

beforeEach(() => {
    initDatabase();
    rawDb().exec("DELETE FROM tracks");
});

describe("applyAnalysisResult", () => {
    it("does not replace a known artist or title with the service's placeholders", async () => {
        const track = await addTrack();

        applyAnalysisResult(track, result({ artist: "Unknown Artist", title: "Unknown Title" }), {
            fingerprint: "fp",
            modelVersion: "v1",
        });

        expect(getTrack("1")).toMatchObject({ artist: "Queen", title: "Song", genre: "rock" });
    });

    it("keeps a partial result in progress until the themes arrive", async () => {
        const track = await addTrack();
        const meta = { fingerprint: "fp", modelVersion: "v1" };

        applyAnalysisResult(track, result({ themes: [] }), { ...meta, partial: true });
        expect(getTrack("1")).toMatchObject({
            title: "Recognised",
            isAnalyzed: true,
            analysisStatus: "processing",
        });

        const themes = [{ label: "love", confidence: 0.9 }];
        applyAnalysisResult(getTrack("1")!, result({ themes }), meta);
        expect(getTrack("1")).toMatchObject({ themes: ["love"], analysisStatus: "done" });
    });

    it("leaves the artist empty when neither the file nor the service knows it", async () => {
        const track = await addTrack({ artist: "" });

        applyAnalysisResult(track, result({ artist: "Unknown Artist" }), {
            fingerprint: "fp",
            modelVersion: "v1",
        });

        expect(getTrack("1")!.artist).toBe("");
    });

    it("accepts results from old cache rows that lack the tag lists", async () => {
        const track = await addTrack();
        // As the app receives them: the lists are missing or null in the stored JSON.
        const old = analysisResultSchema.parse({
            fingerprint: "fp",
            model_version: "v1",
            genre: "rock",
            themes: null,
        });

        expect(() =>
            applyAnalysisResult(track, old, {
                fingerprint: "fp",
                modelVersion: "v1",
            })
        ).not.toThrow();
        expect(getTrack("1")).toMatchObject({ isAnalyzed: true, genre: "rock" });
    });

    it("takes recognised metadata unless the user edited it", async () => {
        await addTrack();
        updateTrack("1", { title: "Mine", userEdited: ["title"] });

        applyAnalysisResult(getTrack("1")!, result({}), { fingerprint: "fp", modelVersion: "v1" });

        expect(getTrack("1")).toMatchObject({ title: "Mine", artist: "Recognised artist" });
    });
});

describe("saveTrackEdits", () => {
    const edits = { title: "Song", artist: "Queen", userTags: [], removedTags: [] };

    it("clears the year, including the release date it was derived from", async () => {
        await addTrack();
        updateTrack("1", { year: 1990, date: "1990" });

        await saveTrackEdits("1", { ...edits, year: undefined });

        const track = getTrack("1")!;
        expect(track.year).toBeUndefined();
        expect(track.date).toBeUndefined();
        expect(track.userEdited).toEqual(["year"]);
    });

    it("does not mark the year as edited when it was only shown from the release date", async () => {
        await addTrack();
        updateTrack("1", { date: "1990-05-01" });

        await saveTrackEdits("1", { ...edits, year: 1990 });

        expect(getTrack("1")!.userEdited).toEqual([]);
    });

    it("keeps the title when the new one is empty or only spaces", async () => {
        await addTrack();
        const before = getTrack("1")!.title;

        await saveTrackEdits("1", { ...edits, title: "   " });

        expect(getTrack("1")!.title).toBe(before);
        expect(getTrack("1")!.userEdited).not.toContain("title");
    });

    it("lets the user clear the artist", async () => {
        await addTrack();

        await saveTrackEdits("1", { ...edits, artist: "  " });

        expect(getTrack("1")).toMatchObject({ artist: "", userEdited: ["artist"] });
    });

    it("saves locally without waiting for the correction upload", async () => {
        await addTrack();
        updateTrack("1", { fingerprint: "fp", genre: "pop" });
        let finishUpload: (value: { id: string }) => void = () => {};
        correctionsApi.create.mockReturnValueOnce(
            new Promise((resolve) => {
                finishUpload = resolve;
            })
        );

        const corrections = saveTrackEdits("1", { ...edits, genre: "rock" });

        expect(getTrack("1")).toMatchObject({ genre: "rock", userEdited: ["genre"] });
        expect(correctionsApi.create).toHaveBeenCalledWith("fp", "genre", "pop", "rock");
        finishUpload({ id: "c" });
        await expect(corrections).resolves.toBe(true);
    });

    it("sends no correction for unanalysed tracks or unchanged fields", async () => {
        await addTrack();
        await expect(saveTrackEdits("1", { ...edits, genre: "rock" })).resolves.toBe(false);
        updateTrack("1", { fingerprint: "fp" });
        await expect(saveTrackEdits("1", { ...edits, genre: "rock" })).resolves.toBe(false);
        expect(correctionsApi.create).not.toHaveBeenCalled();
    });

    it("reports a failed upload without failing the save", async () => {
        await addTrack();
        updateTrack("1", { fingerprint: "fp" });
        correctionsApi.create.mockRejectedValueOnce(new Error("offline"));

        await expect(saveTrackEdits("1", { ...edits, mood: "calm" })).resolves.toBe(false);
        expect(getTrack("1")!.mood).toBe("calm");
    });
});

describe("toggleFavourite", () => {
    it("flips the favourite flag and stamps the change for sync", async () => {
        await addTrack();

        expect(toggleFavourite("1")).toBe(true);
        expect(getTrack("1")!.isFavourite).toBe(true);
        expect(getTrack("1")!.userUpdatedAt).toEqual(expect.any(Number));
        expect(toggleFavourite("1")).toBe(false);
        expect(toggleFavourite("missing")).toBe(false);
    });
});
