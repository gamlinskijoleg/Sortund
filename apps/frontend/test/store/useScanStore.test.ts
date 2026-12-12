import { scanFraction } from "../../src/store/useScanStore";

describe("scanFraction", () => {
    it("is 0 while the total is unknown", () => {
        expect(scanFraction({ done: 0, total: 0 })).toBe(0);
    });

    it("is the share of files read, clamped to 1", () => {
        expect(scanFraction({ done: 30, total: 120 })).toBe(0.25);
        expect(scanFraction({ done: 130, total: 120 })).toBe(1);
    });
});
