import { Id3Error, parseId3, readId3Text, writeId3 } from "../src/library/id3";
import { cleanServiceTitle, parseTrackName } from "../src/library/title-parser";
import { concatBytes } from "../src/analysis/fragment";
import { parsePlaylistLimit } from "../src/library/smart";
import { formatValueLabel } from "../src/i18n";
import { usePlayerStore } from "../src/store/usePlayerStore";

jest.mock("../src/store/useSettingsStore", () => ({
    useSettingsStore: { getState: () => ({ language: "uk" }) },
}));

const AUDIO = new Uint8Array([0xff, 0xfb, 0x90, 0x00, 1, 2, 3, 4, 5]);

describe("title-parser hardening (3.7, 3.8)", () => {
    it("does not suffer catastrophic backtracking on repeated spaces and punctuation", () => {
        const gap = " ".repeat(61); // 250 characters in all, about the longest file name Android allows
        const evil = `${gap}-${gap}Song${gap}-${gap}`;
        const started = Date.now();
        const parsed = parseTrackName({ filename: `${evil}.mp3` });
        const elapsed = Date.now() - started;
        expect(parsed.title).toBe("Song");
        // Takes about 2 ms; backtracking would take minutes. The rest is room for a busy CI machine.
        expect(elapsed).toBeLessThan(2000);
    });

    it("preserves literal $ sequences in bracketed text instead of expanding $& / $'", () => {
        const parsed = parseTrackName({
            filename: "Track (A$AP $& $$ $' Rocky).mp3",
        });
        expect(parsed.title).toContain("A$AP");
        expect(parsed.title).toContain("$&");
        expect(parsed.title).toContain("$$");
        expect(parsed.title).toContain("$'");
        expect(parsed.title).not.toContain("\uE000");

        const cleaned = cleanServiceTitle("Song ($& $$ $' Mix)");
        expect(cleaned).toContain("$&");
        expect(cleaned).toContain("$$");
        expect(cleaned).toContain("$'");
        expect(cleaned).not.toContain("\uE000");
    });
});

describe("ID3 parser & writer hardening (3.2, 3.3, 3.4)", () => {
    it("throws Id3Error when declared tag size exceeds file length", () => {
        // Header claims size = 2000 bytes, but file is only 20 bytes long.
        const truncated = new Uint8Array(20);
        truncated.set([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0x0f, 0x50], 0);
        expect(() => parseId3(truncated)).toThrow(Id3Error);
        expect(() => writeId3(truncated, { title: "New" })).toThrow(Id3Error);
    });

    it("throws Id3Error on ID3v2.4 non-syncsafe frame sizes instead of silently dropping frames", () => {
        // v2.4 header with a frame whose size byte has bit 7 set (0x80 = non-syncsafe uint32 = 128).
        const body = new Uint8Array(128).fill(0x41);
        const frame = concatBytes(
            new Uint8Array([0x41, 0x50, 0x49, 0x43, 0, 0, 0, 0x80, 0, 0]),
            body
        );
        const tagSize = frame.length;
        const header = new Uint8Array([
            0x49,
            0x44,
            0x33,
            4,
            0,
            0,
            (tagSize >> 21) & 0x7f,
            (tagSize >> 14) & 0x7f,
            (tagSize >> 7) & 0x7f,
            tagSize & 0x7f,
        ]);
        const file = concatBytes(header, frame, AUDIO);
        expect(() => parseId3(file)).toThrow(Id3Error);
        expect(() => writeId3(file, { title: "Keep Cover" })).toThrow(Id3Error);
    });

    it("decodes UTF-16BE (encoding 2) text and TXXX frames correctly", () => {
        // "Hi" in UTF-16BE without BOM: 0x00, 0x48, 0x00, 0x69
        const tit2Body = new Uint8Array([2, 0x00, 0x48, 0x00, 0x69]);
        const tit2 = concatBytes(
            new Uint8Array([0x54, 0x49, 0x54, 0x32, 0, 0, 0, tit2Body.length, 0, 0]),
            tit2Body
        );
        // TXXX with encoding 2: desc "MOOD" \0\0 value "calm"
        const be = (s: string) => {
            const out: number[] = [];
            for (let i = 0; i < s.length; i++) {
                const c = s.charCodeAt(i);
                out.push((c >> 8) & 0xff, c & 0xff);
            }
            return out;
        };
        const txxxBody = new Uint8Array([2, ...be("MOOD"), 0, 0, ...be("calm")]);
        const txxx = concatBytes(
            new Uint8Array([0x54, 0x58, 0x58, 0x58, 0, 0, 0, txxxBody.length, 0, 0]),
            txxxBody
        );
        const frames = concatBytes(tit2, txxx);
        const size = frames.length;
        const header = new Uint8Array([
            0x49,
            0x44,
            0x33,
            4,
            0,
            0,
            (size >> 21) & 0x7f,
            (size >> 14) & 0x7f,
            (size >> 7) & 0x7f,
            size & 0x7f,
        ]);
        const file = concatBytes(header, frames, AUDIO);

        const text = readId3Text(file);
        expect(text.TIT2).toBe("Hi");
        expect(text["TXXX:MOOD"]).toBe("calm");

        // Replacing mood must recognize the UTF-16BE TXXX:MOOD frame and replace it rather than duplicate it.
        const updated = writeId3(file, { mood: "happy" });
        const moodFrames = parseId3(updated)!.frames.filter(
            (f) => f.id === "TXXX" && f.description === "MOOD"
        );
        expect(moodFrames).toHaveLength(1);
    });
});

describe("i18n value labels hardening (3.17, 4.17)", () => {
    it("does not leak Object.prototype properties for keys like constructor or toString", () => {
        expect(formatValueLabel("uk", "constructor")).toBe("constructor");
        expect(formatValueLabel("en", "toString")).toBe("toString");
        expect(formatValueLabel("uk", "__proto__")).toBe("__proto__");
    });

    it("translates instruments and styles to Ukrainian case-insensitively", () => {
        expect(formatValueLabel("uk", "Electric guitar")).toBe("електрогітара");
        expect(formatValueLabel("uk", "electric guitar")).toBe("електрогітара");
        expect(formatValueLabel("uk", "Piano")).toBe("піаніно");
        expect(formatValueLabel("uk", "drum and bass")).toBe("драм-н-бейс");
        expect(formatValueLabel("uk", "electronic")).toBe("електроніка");
    });
});

describe("smart playlist limit parsing (3.35)", () => {
    it("parses only positive integers and returns undefined for empty or invalid input", () => {
        expect(parsePlaylistLimit("")).toBeUndefined();
        expect(parsePlaylistLimit("   ")).toBeUndefined();
        expect(parsePlaylistLimit("0")).toBeUndefined();
        expect(parsePlaylistLimit("-5")).toBeUndefined();
        expect(parsePlaylistLimit("abc")).toBeUndefined();
        expect(parsePlaylistLimit("12.5")).toBeUndefined();
        expect(parsePlaylistLimit("25")).toBe(25);
        expect(parsePlaylistLimit(" 100 ")).toBe(100);
    });
});

describe("player store isPlaying selector (3.29)", () => {
    it("tracks isPlaying boolean without requiring useAudioPlayerStatus", () => {
        expect(usePlayerStore.getState().isPlaying).toBe(false);
        usePlayerStore.getState().setIsPlaying(true);
        expect(usePlayerStore.getState().isPlaying).toBe(true);
        usePlayerStore.getState().setIsPlaying(false);
        expect(usePlayerStore.getState().isPlaying).toBe(false);
    });
});
