import { formatValueLabel } from "../../src/i18n";

jest.mock("../../src/store/useSettingsStore", () => ({
    useSettingsStore: { getState: () => ({ language: "uk" }) },
}));

describe("formatValueLabel", () => {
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
