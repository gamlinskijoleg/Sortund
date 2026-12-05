import { applyPlurals, pluralIndex } from "../../src/i18n/plural";

describe("plural forms", () => {
    const uk = (n: number) => `${n} ${applyPlurals("uk", "{n|трек|треки|треків}", { n })}`;

    it("picks Ukrainian one / few / many", () => {
        expect(uk(1)).toBe("1 трек");
        expect(uk(2)).toBe("2 треки");
        expect(uk(5)).toBe("5 треків");
        expect(uk(11)).toBe("11 треків");
        expect(uk(12)).toBe("12 треків");
        expect(uk(21)).toBe("21 трек");
        expect(uk(23)).toBe("23 треки");
        expect(uk(0)).toBe("0 треків");
        expect(uk(111)).toBe("111 треків");
    });

    it("picks English one / other", () => {
        expect(pluralIndex("en", 1)).toBe(0);
        expect(pluralIndex("en", 0)).toBe(1);
        expect(applyPlurals("en", "{n|track|tracks}", { n: 2 })).toBe("tracks");
        expect(applyPlurals("en", "{n|track|tracks}", { n: 1 })).toBe("track");
    });

    it("leaves a marker alone when its parameter is missing", () => {
        expect(applyPlurals("en", "{n|a|b}", {})).toBe("{n|a|b}");
    });
});
