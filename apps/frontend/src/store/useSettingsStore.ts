import { create } from "zustand";
import { kvGet, kvSet } from "../data/db";
import { SORT_DIRS, SORT_KEYS, type SortDir, type SortKey } from "../data/types";
import { isOneOf } from "../utils/guards";

export type Language = "uk" | "en";
export type ThemeMode = "system" | "light" | "dark";

interface SettingsState {
    language: Language;
    themeMode: ThemeMode;
    /** Sorting of the library on the music screen; newest additions first until the user picks another. */
    sortKey: SortKey;
    sortDir: SortDir;
    loaded: boolean;
    load: () => void;
    setLanguage: (language: Language) => void;
    setThemeMode: (mode: ThemeMode) => void;
    setSort: (key: SortKey, dir: SortDir) => void;
}

/** Interface language, theme and library sorting, persisted in the local SQLite database. */
export const useSettingsStore = create<SettingsState>((set) => ({
    language: "uk",
    themeMode: "system",
    sortKey: "addedAt",
    sortDir: "desc",
    loaded: false,
    load: () => {
        try {
            const language = kvGet("settings.language");
            const themeMode = kvGet("settings.theme");
            const sortKey = kvGet("settings.sortKey");
            const sortDir = kvGet("settings.sortDir");
            set({
                language: language === "en" ? "en" : "uk",
                themeMode: themeMode === "light" || themeMode === "dark" ? themeMode : "system",
                ...(isOneOf(SORT_KEYS, sortKey) &&
                    isOneOf(SORT_DIRS, sortDir) && { sortKey, sortDir }),
                loaded: true,
            });
        } catch {
            set({ loaded: true });
        }
    },
    setLanguage: (language) => {
        kvSet("settings.language", language);
        set({ language });
    },
    setThemeMode: (themeMode) => {
        kvSet("settings.theme", themeMode);
        set({ themeMode });
    },
    setSort: (sortKey, sortDir) => {
        kvSet("settings.sortKey", sortKey);
        kvSet("settings.sortDir", sortDir);
        set({ sortKey, sortDir });
    },
}));
