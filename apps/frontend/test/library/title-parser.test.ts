import golden from "../fixtures/title-golden.json";
import {
    applyNameLookup,
    cleanServiceTitle,
    cleanTagArtist,
    nameKey,
    parseTrackName,
} from "../../src/library/title-parser";

type GoldenRow = {
    file: string;
    tagTitle?: string;
    tagArtist?: string;
    tagAlbum?: string;
    artist: string;
    title: string;
    disputed?: boolean;
};

const parse = (filename: string, tags: Partial<GoldenRow> = {}) =>
    parseTrackName({ filename, ...tags });

describe("parseTrackName", () => {
    it("drops video noise and trusts the name over a channel tag", () => {
        expect(
            parse("x.mp3", { tagTitle: "a-ha - Take On Me (Lyrics)", tagArtist: "Vibe Music" })
        ).toMatchObject({ artist: "a-ha", title: "Take On Me" });
        expect(parse("AC_DC - Back In Black (Official Video).mp3")).toMatchObject({
            artist: "AC DC",
            title: "Back In Black",
        });
    });

    it("keeps brackets that belong to the title and real versions", () => {
        expect(
            parse("Dead Or Alive - You Spin Me Round (Like a Record) (Official Video).mp3").title
        ).toBe("You Spin Me Round (Like a Record)");
        expect(parse("Papa Roach - Last Resort (Squeaky Clean Version).mp3").title).toBe(
            "Last Resort (Clean)"
        );
        expect(parse("Ricky Martin - She Bangs (English).mp3").title).toBe("She Bangs (English)");
    });

    it("removes remasters, keeps feat. in one spelling", () => {
        expect(
            parse("Blue Moon (1999 Remastered).mp3", { tagArtist: "Frank Sinatra" })
        ).toMatchObject({
            artist: "Frank Sinatra",
            title: "Blue Moon",
        });
        expect(parse("Madcon ft Ray Dalton - Don't Worry (lyrics).mp3")).toMatchObject({
            artist: "Madcon",
            title: "Don't Worry (feat. Ray Dalton)",
        });
    });

    it("reads underscores, Cyrillic noise words and transliterations", () => {
        expect(parse("Жадан_і_Собаки_–_Мальви_Офіційне_відео.mp3")).toMatchObject({
            artist: "Жадан і Собаки",
            title: "Мальви",
        });
        expect(parse("ZWYNTAR - Дівча (Divcha) [Official Lyrics Video].mp3").title).toBe("Дівча");
        expect(parse("Аеліта (1965).mp3")).toMatchObject({
            title: "Аеліта",
            year: 1965,
            artist: "",
        });
    });

    it("turns the order around when the tag names the right side", () => {
        expect(
            parse("x.mp3", {
                tagTitle: "In The End [Official HD Music Video] - Linkin Park",
                tagArtist: "Linkin Park",
            })
        ).toMatchObject({ artist: "Linkin Park", title: "In The End" });
    });

    it("understands anime uploads and covers", () => {
        expect(
            parse("Chainsaw_Man_Ending_10_Full『Dogland』by_People_1_Lyrics_KANROMENG.mp3")
        ).toMatchObject({
            artist: "People 1",
            title: "Dogland",
        });
        expect(
            parse("APT_UKR_cover_by_EiviLam_&_Oli_ROSÉ_&_Bruno_Mars_українською.mp3")
        ).toMatchObject({
            artist: "EiviLam & Oli",
            title: "APT",
            isCover: true,
        });
        expect(
            parse("x.mp3", { tagTitle: "【Ado】罪と罰 歌いました", tagArtist: "Ado" })
        ).toMatchObject({
            artist: "Ado",
            title: "罪と罰",
            isCover: true,
        });
    });

    it("asks for an online check only when unsure", () => {
        expect(parse("Тетяна.mp3")).toMatchObject({
            artist: "",
            title: "Тетяна",
            needsLookup: true,
        });
        expect(
            parse("x.mp3", { tagTitle: "Bad Liar", tagArtist: "Imagine Dragons" }).needsLookup
        ).toBe(false);
        expect(parse("Ado-FREEDOM.mp3").needsLookup).toBe(true);
    });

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

    it("keeps $ sequences of the name as they are", () => {
        const { title } = parse("Track (A$AP $& $$ $' Rocky).mp3");
        expect(title).toContain("A$AP $& $$ $' Rocky");
    });
});

describe("cleanServiceTitle", () => {
    it("drops remaster notes from recognised titles and keeps the rest", () => {
        expect(cleanServiceTitle("Knockin' On Heaven's Door (2022 Remaster)")).toBe(
            "Knockin' On Heaven's Door"
        );
        expect(cleanServiceTitle("Take On Me (2015 Remastered Version)")).toBe("Take On Me");
        expect(cleanServiceTitle("Fly Me to the Moon (feat. Count Basie and His Orchestra)")).toBe(
            "Fly Me to the Moon (feat. Count Basie and His Orchestra)"
        );
        expect(cleanServiceTitle("Symptom of the Universe - 2009 Remaster")).toBe(
            "Symptom of the Universe"
        );
    });

    it("keeps $ sequences of the title as they are", () => {
        expect(cleanServiceTitle("Song ($& $$ $' Mix)")).toBe("Song ($& $$ $' Mix)");
    });
});

describe("cleanTagArtist", () => {
    it("removes channel decorations", () => {
        expect(cleanTagArtist("Queen Official")).toBe("Queen");
        expect(cleanTagArtist("Selena Gomez Topic")).toBe("Selena Gomez");
        expect(cleanTagArtist("RamJamVEVO")).toBe("RamJam");
        expect(cleanTagArtist("This Is Queen")).toBe("Queen");
        expect(cleanTagArtist("͔")).toBe("");
    });
});

/**
 * Accuracy on a real library (~1000 downloaded files): the expected artist and title are what
 * a person who knows the music would read from the name and tags, without adding what is not
 * there (a file named only "Тетяна" has no artist). Spelling is compared loosely (letters and
 * digits only), because apostrophes and slashes are often lost in file names.
 */
describe("golden library", () => {
    const rows: GoldenRow[] = golden;
    const results = rows.map((row) => {
        const got = parseTrackName({
            filename: row.file,
            tagTitle: row.tagTitle,
            tagArtist: row.tagArtist,
            tagAlbum: row.tagAlbum,
        });
        const ok =
            nameKey(got.artist) === nameKey(row.artist) &&
            nameKey(got.title) === nameKey(row.title);
        return { row, got, ok };
    });

    it("parses at least 90 % of the files correctly offline", () => {
        const settled = results.filter((r) => !r.row.disputed);
        const accuracy = settled.filter((r) => r.ok).length / settled.length;
        const misses = settled
            .filter((r) => !r.ok)
            .map(
                (r) =>
                    `${r.row.file}\n   want ${r.row.artist} | ${r.row.title}\n   got  ${r.got.artist} | ${r.got.title}`
            );
        if (accuracy < 0.9)
            throw new Error(`accuracy ${(accuracy * 100).toFixed(1)} %\n${misses.join("\n")}`);
        console.info(`title parser: ${(accuracy * 100).toFixed(1)} % of ${settled.length} files`);
    });

    it("flags most misses for the online check", () => {
        const misses = results.filter((r) => !r.ok && !r.row.disputed);
        const flagged = misses.filter((r) => r.got.needsLookup).length;
        expect(flagged / Math.max(1, misses.length)).toBeGreaterThanOrEqual(0.6);
    });
});

describe("applyNameLookup", () => {
    const library = new Set([nameKey("Zwyntar")]);

    it("takes a catalogue split and keeps the file's notes", () => {
        const parsed = parse("Muse_Citizen_Erased_XX_Anniversary_RemiXX (Live).mp3");
        expect(
            applyNameLookup(
                parsed,
                {
                    artist: "Muse",
                    title: "Citizen Erased XX Anniversary RemiXX",
                    source: "ytmusic",
                },
                library
            )
        ).toEqual({ artist: "Muse", title: "Citizen Erased XX Anniversary RemiXX (Live)" });
    });

    it("fills a bare title's artist only when it is safe", () => {
        const kazhany = parse("Кажани.mp3");
        expect(
            applyNameLookup(
                kazhany,
                { artist: "Zwyntar", title: null, source: "agreement" },
                library
            )
        ).toEqual({
            artist: "Zwyntar",
            title: "Кажани",
        });
        expect(
            applyNameLookup(
                kazhany,
                { artist: "Somebody", title: null, source: "agreement" },
                library
            )
        ).toBeNull();
        const tagged = parse("x.mp3", {
            tagTitle: "Fly Me To The Moon",
            tagArtist: "Frank Sinatra, Count Basie",
        });
        expect(
            applyNameLookup(
                tagged,
                { artist: "Frank Sinatra", title: null, source: "agreement" },
                library
            )
        ).toBeNull();
        const anime = parse("Haikyuu!! Season 2 OP 1 - Im a believer Lyrics.mp3");
        expect(
            applyNameLookup(
                anime,
                { artist: "Smash Mouth", title: null, source: "agreement" },
                library
            )
        ).toBeNull();
    });

    it("ignores empty answers and covers", () => {
        expect(
            applyNameLookup(
                parse("Тетяна.mp3"),
                { artist: null, title: null, source: null },
                library
            )
        ).toBeNull();
        expect(
            applyNameLookup(
                parse("Gangnam Style UKR cover by Oli  PSY українською.mp3"),
                { artist: "PSY", title: "Gangnam Style", source: "ytmusic" },
                library
            )
        ).toBeNull();
    });
});
