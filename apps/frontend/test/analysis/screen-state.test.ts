import {
    dismissUsageCard,
    pickAnalysisFilter,
    shouldShowUsageCard,
    visibleFilters,
    type FilterCounts,
} from "../../src/analysis/screen-state";

const counts = (partial: Partial<FilterCounts>): FilterCounts => ({
    all: 10,
    none: 0,
    pending: 0,
    failed: 0,
    done: 0,
    ...partial,
});

describe("pickAnalysisFilter", () => {
    it("opens on new tracks first, then processing, then failed", () => {
        expect(pickAnalysisFilter(counts({ none: 2, pending: 3, failed: 1 }), null)).toBe("none");
        expect(pickAnalysisFilter(counts({ pending: 3, failed: 1 }), null)).toBe("pending");
        expect(pickAnalysisFilter(counts({ failed: 1, done: 9 }), null)).toBe("failed");
        expect(pickAnalysisFilter(counts({ done: 10 }), null)).toBe("all");
    });

    it("keeps the user's tab while it has tracks", () => {
        expect(pickAnalysisFilter(counts({ none: 2, done: 8 }), "done")).toBe("done");
        expect(pickAnalysisFilter(counts({ none: 2 }), "all")).toBe("all");
    });

    it("moves on when the chosen tab empties", () => {
        expect(pickAnalysisFilter(counts({ pending: 0, failed: 2 }), "pending")).toBe("failed");
        expect(pickAnalysisFilter(counts({ done: 10 }), "none")).toBe("all");
    });
});

describe("visibleFilters", () => {
    it("hides empty tabs except 'all'", () => {
        expect(visibleFilters(counts({ none: 1, done: 9 }))).toEqual(["all", "none", "done"]);
        expect(visibleFilters(counts({ all: 0 }))).toEqual(["all"]);
    });
});

describe("usage card", () => {
    const usage = (used: number, limit = 100) => ({
        used,
        limit,
        remaining: Math.max(0, limit - used),
        periodStart: "2026-12-01",
    });

    it("stays hidden while the limit is far and enough analyses are left", () => {
        expect(shouldShowUsageCard(usage(23, 10000), 6, null)).toBe(false);
    });

    it("appears near the limit or when the library exceeds what is left", () => {
        expect(shouldShowUsageCard(usage(80), 0, null)).toBe(true);
        expect(shouldShowUsageCard(usage(10), 95, null)).toBe(true);
    });

    it("stays dismissed for the period until the remainder becomes critical", () => {
        const dismissed = dismissUsageCard(usage(85));
        expect(shouldShowUsageCard(usage(90), 0, dismissed)).toBe(false);
        expect(shouldShowUsageCard(usage(97), 0, dismissed)).toBe(true);
        const dismissedCritical = dismissUsageCard(usage(97));
        expect(shouldShowUsageCard(usage(99), 0, dismissedCritical)).toBe(false);
    });

    it("comes back in a new period", () => {
        const dismissed = dismissUsageCard(usage(85));
        expect(shouldShowUsageCard({ ...usage(85), periodStart: "2027-01-01" }, 0, dismissed)).toBe(
            true
        );
    });
});
