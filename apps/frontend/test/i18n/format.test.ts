import { formatDateTime } from "../../src/i18n/format";

describe("formatDateTime", () => {
    const ms = new Date(2026, 4, 12, 16, 49).getTime();

    it("uses the app language, not the device locale", () => {
        expect(formatDateTime(ms, "uk")).toBe("12.05.2026, 16:49");
        expect(formatDateTime(ms, "en")).toBe("12/05/2026, 16:49");
    });
});
