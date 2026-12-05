import type { Language } from "../store/useSettingsStore";

const LOCALES: Record<Language, string> = { uk: "uk-UA", en: "en-GB" };

/** Date and time in the app language (not the device locale), e.g. "12.05.2026, 16:49". */
export function formatDateTime(ms: number, language: Language): string {
    return new Date(ms).toLocaleString(LOCALES[language], {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
    });
}
