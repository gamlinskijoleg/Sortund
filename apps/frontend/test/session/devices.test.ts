/** Device list helpers: device headers, model names, waiting time and "last seen" labels. */
import {
    deviceHeaderValues,
    deviceModelLabel,
    hoursUntil,
    lastSeen,
} from "../../src/session/devices";

describe("deviceModelLabel", () => {
    it("adds the brand when the model name lacks it", () => {
        expect(deviceModelLabel("samsung", "SM-S918B")).toBe("Samsung SM-S918B");
    });

    it("keeps names that already contain the brand, and Google models alone", () => {
        expect(deviceModelLabel("Xiaomi", "Xiaomi 13T")).toBe("Xiaomi 13T");
        expect(deviceModelLabel("google", "Pixel 8 Pro")).toBe("Pixel 8 Pro");
    });

    it("falls back to whatever is known", () => {
        expect(deviceModelLabel(null, "Pixel 7")).toBe("Pixel 7");
        expect(deviceModelLabel("OnePlus", null)).toBe("OnePlus");
        expect(deviceModelLabel(null, null)).toBe("");
    });
});

describe("deviceHeaderValues", () => {
    it("builds model, OS and type headers", () => {
        expect(
            deviceHeaderValues({
                brand: "google",
                modelName: "Pixel 8 Pro",
                osName: "Android",
                osVersion: "15",
                deviceType: 1,
            })
        ).toEqual({
            "X-Device-Model": "Pixel 8 Pro",
            "X-Device-OS": "Android 15",
            "X-Device-Type": "phone",
        });
    });

    it("drops characters HTTP headers cannot carry and omits empty values", () => {
        const headers = deviceHeaderValues({
            brand: null,
            modelName: "Тест Phone\n2",
            osName: null,
            osVersion: null,
            deviceType: null,
        });
        expect(headers).toEqual({ "X-Device-Model": "Phone 2", "X-Device-Type": "unknown" });
    });
});

describe("hoursUntil", () => {
    const now = Date.parse("2026-12-11T03:15:00Z");

    it("rounds the remaining time up to whole hours", () => {
        expect(hoursUntil("2026-12-11T20:15:00Z", now)).toBe(17);
        expect(hoursUntil("2026-12-11T03:16:00Z", now)).toBe(1);
    });

    it("is 0 once the moment has passed or cannot be read", () => {
        expect(hoursUntil("2026-12-11T03:15:00Z", now)).toBe(0);
        expect(hoursUntil("2026-12-10T00:00:00Z", now)).toBe(0);
        expect(hoursUntil("not a date", now)).toBe(0);
    });
});

describe("lastSeen", () => {
    const now = Date.parse("2026-12-11T12:00:00Z");
    const ago = (ms: number) => new Date(now - ms).toISOString();

    it("picks the unit by age", () => {
        expect(lastSeen(ago(2 * 60_000), now)).toEqual({ unit: "now" });
        expect(lastSeen(ago(15 * 60_000), now)).toEqual({ unit: "minutes", n: 15 });
        expect(lastSeen(ago(2 * 3_600_000), now)).toEqual({ unit: "hours", n: 2 });
        expect(lastSeen(ago(9 * 86_400_000), now)).toEqual({ unit: "days", n: 9 });
    });

    it("shows the date after a month", () => {
        const at = now - 45 * 86_400_000;
        expect(lastSeen(new Date(at).toISOString(), now)).toEqual({ unit: "date", ms: at });
    });
});
