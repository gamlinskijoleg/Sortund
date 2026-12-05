import type { MusicTrack } from "../../src/data/types";
import { buildM3U, matchM3UEntries, parseM3U } from "../../src/library/m3u";

const t = (assetId: string, path: string, over: Partial<MusicTrack> = {}): MusicTrack => ({
    assetId,
    sourceUri: `file://${path}`,
    title: assetId,
    artist: "Artist",
    color: "#000",
    duration: 0,
    ...over,
});

describe("matchM3UEntries", () => {
    const lib = [
        t("a1", "/storage/emulated/0/Music/Album A/01 Intro.mp3"),
        t("b1", "/storage/emulated/0/Music/Album B/01 Intro.mp3"),
        t("c", "/storage/emulated/0/Music/Пісня.mp3"),
    ];

    it("tells files with the same name apart by their folders", () => {
        const text = [
            "#EXTM3U",
            "C:\\Users\\me\\Music\\Album A\\01 Intro.mp3",
            "../Album B/01 Intro.mp3",
        ].join("\r\n");
        expect(matchM3UEntries(parseM3U(text).entries, lib).assetIds).toEqual(["a1", "b1"]);
    });

    it("matches full paths, percent-encoded file URIs and non-Latin names", () => {
        const text = [
            "/storage/emulated/0/Music/Album B/01 Intro.mp3",
            "file:///storage/emulated/0/Music/%D0%9F%D1%96%D1%81%D0%BD%D1%8F.mp3",
        ].join("\n");
        expect(matchM3UEntries(parseM3U(text).entries, lib).assetIds).toEqual(["b1", "c"]);
    });

    it("skips repeated entries and reports the unmatched ones", () => {
        const text = ["Пісня.mp3", "пісня.MP3", "missing.mp3"].join("\n");
        const result = matchM3UEntries(parseM3U(text).entries, lib);
        expect(result.assetIds).toEqual(["c"]);
        expect(result.unmatched.map((e) => e.path)).toEqual(["missing.mp3"]);
    });
});

describe("parseM3U / buildM3U", () => {
    it("strips a UTF-8 BOM and reads #EXTINF", () => {
        const parsed = parseM3U("\uFEFF#EXTM3U\n#EXTINF:215,Океан Ельзи - Обійми\nObiimy.mp3\n");
        expect(parsed.entries).toEqual([
            { path: "Obiimy.mp3", durationSec: 215, artist: "Океан Ельзи", title: "Обійми" },
        ]);
    });

    it("keeps each entry on one line even if a title contains a line break", () => {
        const text = buildM3U("Mix", [
            t("x", "/storage/emulated/0/Music/x.mp3", { title: "Line\nbreak", duration: 1000 }),
        ]);
        const parsed = parseM3U(text);
        expect(parsed.entries).toHaveLength(1);
        expect(parsed.entries[0]!.path).toBe("/storage/emulated/0/Music/x.mp3");
    });
});
