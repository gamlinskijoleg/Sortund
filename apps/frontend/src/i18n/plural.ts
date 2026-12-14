import type { Language } from "../store/useSettingsStore";

/**
 * Index of the plural form for `n`: English has two forms (one, other), Ukrainian three
 * (1 трек, 2 треки, 5 треків; 21 трек, 11 треків).
 */
export function pluralIndex(language: Language, n: number): number {
    const abs = Math.abs(n);
    if (language === "en") return abs === 1 ? 0 : 1;
    if (!Number.isInteger(abs)) return 2;
    const last = abs % 10;
    const lastTwo = abs % 100;
    if (last === 1 && lastTwo !== 11) return 0;
    if (last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14)) return 1;
    return 2;
}

/** Replaces `{n|one|few|many}` (English: `{n|one|other}`) with the form that fits params.n. */
export function applyPlurals(
    language: Language,
    text: string,
    params: Record<string, string | number>
): string {
    return text.replace(/\{(\w+)\|([^}]+)\}/g, (match, name: string, forms: string) => {
        const value = Number(params[name]);
        if (params[name] === undefined || Number.isNaN(value)) return match;
        const list = forms.split("|");
        return list[Math.min(pluralIndex(language, value), list.length - 1)] ?? match;
    });
}
