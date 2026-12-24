import { compareMetrics } from "../src/models/models.service";
import { hashRefreshToken, refreshTokenMatches } from "../src/sessions/sessions.service";
import { deviceInfoFromHeaders } from "../src/sessions/device-info";
import { canManageSessions, manageableFrom } from "../src/sessions/session-policy";
import { incomingWins } from "../src/sync/sync.service";
import {
    MIN_SIMILARITY,
    cosineSimilarity,
    monthBounds,
    rankSimilar,
} from "../src/analysis/analysis.service";
import type { ModelMetrics } from "../src/models/entities/model-version.entity";

const metrics = (accuracy: number, macro_f1: number): ModelMetrics => ({
    accuracy,
    macro_f1,
    f1_per_genre: {},
    confusion_matrix: [],
    labels: [],
});

describe("compareMetrics (model activation rule)", () => {
    it("never mixes versions trained on different features", () => {
        const effnet = { ...metrics(0.6, 0.5), feature_size: 1280 };
        const legacy = metrics(0.9, 0.9); // v1: AST features, no feature_size recorded
        expect(compareMetrics(effnet, legacy)).toEqual({
            canActivate: false,
            incompatible: true,
            accuracyDelta: null,
            macroF1Delta: null,
        });
        expect(compareMetrics(legacy, effnet).canActivate).toBe(false);
        expect(
            compareMetrics({ ...metrics(0.7, 0.6), feature_size: 1280 }, effnet).canActivate
        ).toBe(true);
    });

    it("allows activation when there is no active model", () => {
        expect(compareMetrics(metrics(0.5, 0.5), null).canActivate).toBe(true);
    });

    it("allows equal or better metrics", () => {
        expect(compareMetrics(metrics(0.8, 0.8), metrics(0.8, 0.8)).canActivate).toBe(true);
        const better = compareMetrics(metrics(0.85, 0.81), metrics(0.8, 0.8));
        expect(better.canActivate).toBe(true);
        expect(better.accuracyDelta).toBeCloseTo(0.05);
    });

    it("refuses when any metric is worse", () => {
        const worse = compareMetrics(metrics(0.79, 0.9), metrics(0.8, 0.8));
        expect(worse).toMatchObject({ canActivate: false, incompatible: false });
        expect(compareMetrics(metrics(0.9, 0.79), metrics(0.8, 0.8)).canActivate).toBe(false);
    });

    it("refuses a version without metrics", () => {
        expect(compareMetrics(null, metrics(0.8, 0.8)).canActivate).toBe(false);
    });
});

describe("incomingWins (last write wins)", () => {
    it("accepts new keys", () => expect(incomingWins(5, undefined)).toBe(true));
    it("accepts newer changes", () => expect(incomingWins(10, 5)).toBe(true));
    it("rejects older or equal changes", () => {
        expect(incomingWins(5, 10)).toBe(false);
        expect(incomingWins(5, 5)).toBe(false);
    });
});

describe("cosineSimilarity", () => {
    it("is 1 for identical direction and 0 for orthogonal vectors", () => {
        expect(cosineSimilarity([1, 2, 3], [2, 4, 6])).toBeCloseTo(1);
        expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    });
    it("handles zero vectors", () => {
        expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
    });
    it("compares vectors of different lengths over the shorter one", () => {
        expect(cosineSimilarity([1, 0, 5], [1, 0])).toBeCloseTo(1);
        expect(cosineSimilarity([1, 0], [1, 0, 5])).toBeCloseTo(1);
    });
});

describe("rankSimilar", () => {
    const embeddings = new Map<string, number[]>([
        ["same", [1, 0, 0]],
        ["close", [0.9, 0.3, 0]],
        ["weak", [0.25, 1, 0]],
        ["orthogonal", [0, 0, 1]],
        ["opposite", [-1, 0, 0]],
    ]);
    const all = [...embeddings.keys()];

    it("drops unrelated and opposite tracks (no negative or near-zero scores)", () => {
        const result = rankSimilar([1, 0, 0], embeddings, all, 10);
        expect(result.map((r) => r.fingerprint)).toEqual(["same", "close"]);
        expect(result.every((r) => r.score >= MIN_SIMILARITY)).toBe(true);
    });

    it("sorts by score, respects the limit and skips tracks without an embedding", () => {
        const result = rankSimilar([1, 0, 0], embeddings, ["missing", ...all], 1);
        expect(result).toEqual([{ fingerprint: "same", score: 1 }]);
    });
});

describe("monthBounds", () => {
    it("returns the calendar month in UTC", () => {
        const { start, end } = monthBounds(new Date("2026-02-15T10:00:00Z"));
        expect(start.toISOString()).toBe("2026-02-01T00:00:00.000Z");
        expect(end.toISOString()).toBe("2026-03-01T00:00:00.000Z");
    });
    it("rolls over the year", () => {
        const { end } = monthBounds(new Date("2026-12-31T23:00:00Z"));
        expect(end.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    });
});

describe("refresh token hashing", () => {
    // Two JWTs of one session share their first 72+ bytes (header + start of payload).
    const prefix =
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3OC0xMjM0LTEyMzQtMTIzNC0xMjM0NTY3ODkwMTIi";
    const oldToken = `${prefix}.old-signature`;
    const newToken = `${prefix}.new-signature`;

    it("does not accept a rotated-out token that shares the first 72 bytes", () => {
        const stored = hashRefreshToken(newToken);
        expect(refreshTokenMatches(newToken, stored)).toBe(true);
        expect(refreshTokenMatches(oldToken, stored)).toBe(false);
    });

    it("rejects a hash of a different length without comparing", () => {
        expect(refreshTokenMatches(newToken, "sha256:short")).toBe(false);
    });
});

describe("session management age (24 h rule)", () => {
    const created = new Date("2026-12-10T20:15:00Z");

    it("refuses before a full day has passed", () => {
        expect(canManageSessions(created, new Date("2026-12-11T20:14:59Z"))).toBe(false);
    });

    it("allows exactly 24 h after sign-in and later", () => {
        expect(manageableFrom(created).toISOString()).toBe("2026-12-11T20:15:00.000Z");
        expect(canManageSessions(created, new Date("2026-12-11T20:15:00Z"))).toBe(true);
        expect(canManageSessions(created, new Date("2026-12-20T00:00:00Z"))).toBe(true);
    });
});

describe("deviceInfoFromHeaders", () => {
    it("reads and cleans the device headers", () => {
        expect(
            deviceInfoFromHeaders({
                "x-device-model": "  Pixel\u0000 8   Pro ",
                "x-device-os": "Android 15",
                "x-device-type": "phone",
            })
        ).toEqual({ deviceModel: "Pixel 8 Pro", deviceOs: "Android 15", deviceType: "phone" });
    });

    it("drops missing, empty and unknown values and cuts long ones", () => {
        const info = deviceInfoFromHeaders({
            "x-device-model": "x".repeat(300),
            "x-device-os": "   ",
            "x-device-type": "toaster",
        });
        expect(info.deviceModel).toHaveLength(100);
        expect(info.deviceOs).toBeNull();
        expect(info.deviceType).toBeNull();
        expect(deviceInfoFromHeaders({})).toEqual({
            deviceModel: null,
            deviceOs: null,
            deviceType: null,
        });
    });
});
