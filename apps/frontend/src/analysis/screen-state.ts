/** Pure decisions behind the AI screen: which filter tab is shown and when the limit card appears. */
import { z } from "zod";

export type AnalysisFilter = "all" | "none" | "pending" | "failed" | "done";
export type FilterCounts = Record<AnalysisFilter, number>;

/** Tabs that need attention come first when the screen opens. */
const PRIORITY: AnalysisFilter[] = ["none", "pending", "failed"];
const ORDER: AnalysisFilter[] = ["all", "none", "pending", "failed", "done"];

/**
 * The tab to show: the user's choice while it still has tracks, otherwise the first non-empty
 * tab by priority (new → processing → failed), otherwise "all".
 */
export function pickAnalysisFilter(
    counts: FilterCounts,
    chosen: AnalysisFilter | null
): AnalysisFilter {
    if (chosen && (chosen === "all" || counts[chosen] > 0)) return chosen;
    return PRIORITY.find((key) => counts[key] > 0) ?? "all";
}

/** "All" is always offered; other tabs only when they contain tracks. */
export function visibleFilters(counts: FilterCounts): AnalysisFilter[] {
    return ORDER.filter((key) => key === "all" || counts[key] > 0);
}

export type UsageInfo = { used: number; limit: number; remaining: number; periodStart: string };
export const usageDismissalSchema = z.object({ period: z.string(), critical: z.boolean() });
export type UsageDismissal = z.infer<typeof usageDismissalSchema>;

const WARN_USED_SHARE = 0.8;
const CRITICAL_LEFT_SHARE = 0.05;

function isCritical(usage: UsageInfo): boolean {
    return usage.limit > 0 && usage.remaining < usage.limit * CRITICAL_LEFT_SHARE;
}

/**
 * The limit card is shown only when it matters: 80 % of the monthly limit is used, or the
 * library holds more unanalysed tracks than analyses are left. A dismissed card stays hidden
 * for the rest of the period unless the remainder drops below 5 % afterwards.
 */
export function shouldShowUsageCard(
    usage: UsageInfo,
    unanalyzed: number,
    dismissal: UsageDismissal | null
): boolean {
    const nearLimit = usage.limit <= 0 || usage.used >= usage.limit * WARN_USED_SHARE;
    if (!nearLimit && unanalyzed <= usage.remaining) return false;
    if (!dismissal || dismissal.period !== usage.periodStart) return true;
    return isCritical(usage) && !dismissal.critical;
}

export function dismissUsageCard(usage: UsageInfo): UsageDismissal {
    return { period: usage.periodStart, critical: isCritical(usage) };
}
