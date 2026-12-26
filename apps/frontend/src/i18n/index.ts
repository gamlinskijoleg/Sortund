import { formatListeningTime } from "../library/track-utils";
import { useCallback } from "react";
import { useSettingsStore, type Language } from "../store/useSettingsStore";
import { en } from "./en";
import { applyPlurals } from "./plural";
import { uk } from "./uk";

export type TranslationKey = keyof typeof en;

const dictionaries: Record<Language, Record<TranslationKey, string>> = { en, uk };

export function translate(
    language: Language,
    key: TranslationKey,
    params?: Record<string, string | number>
): string {
    let text = dictionaries[language][key];
    if (params) {
        text = applyPlurals(language, text, params);
        for (const [name, value] of Object.entries(params)) {
            text = text.replaceAll(`{${name}}`, String(value));
        }
    }
    return text;
}

/** Translation outside React (e.g. alerts in async code). */
export function t(key: TranslationKey, params?: Record<string, string | number>): string {
    return translate(useSettingsStore.getState().language, key, params);
}

export function useT() {
    const language = useSettingsStore((s) => s.language);
    return useCallback(
        (key: TranslationKey, params?: Record<string, string | number>) =>
            translate(language, key, params),
        [language]
    );
}

const LANGUAGE_NAMES: Record<Language, Record<string, string>> = {
    uk: {
        instrumental: "Інструментал",
        uk: "Українська",
        en: "Англійська",
        pl: "Польська",
        de: "Німецька",
        fr: "Французька",
        es: "Іспанська",
        it: "Італійська",
        ja: "Японська",
        ko: "Корейська",
        pt: "Португальська",
        ru: "Російська",
    },
    en: {
        instrumental: "Instrumental",
        uk: "Ukrainian",
        en: "English",
        pl: "Polish",
        de: "German",
        fr: "French",
        es: "Spanish",
        it: "Italian",
        ja: "Japanese",
        ko: "Korean",
        pt: "Portuguese",
        ru: "Russian",
    },
};

const VALUE_LABELS: Record<Language, Record<string, string>> = {
    uk: {
        blues: "блюз",
        classical: "класика",
        country: "кантрі",
        disco: "диско",
        hiphop: "хіп-хоп",
        jazz: "джаз",
        metal: "метал",
        pop: "поп",
        reggae: "реггі",
        rock: "рок",
        energetic: "енергійний",
        happy: "радісний",
        calm: "спокійний",
        sad: "сумний",
        romantic: "романтичний",
        aggressive: "агресивний",
        dark: "похмурий",
        male: "чоловічий вокал",
        female: "жіночий вокал",
        rap: "реп",
        vocal: "вокал",
        love: "кохання",
        heartbreak: "розставання",
        party: "вечірка",
        friendship: "дружба",
        freedom: "свобода",
        struggle: "боротьба",
        war: "війна",
        homeland: "батьківщина",
        nature: "природа",
        nostalgia: "ностальгія",
        success: "успіх",
        faith: "віра",
        society: "суспільство",
        loneliness: "самотність",
        "self-confidence": "впевненість",
        // Instruments (apps/ai-worker/app/ml/audio_tags.py) and those only older analyses hold
        guitar: "гітара",
        "electric guitar": "електрогітара",
        "bass guitar": "бас-гітара",
        "acoustic guitar": "акустична гітара",
        banjo: "банджо",
        sitar: "ситар",
        mandolin: "мандоліна",
        ukulele: "укулеле",
        piano: "піаніно",
        "electric piano": "електропіаніно",
        organ: "орган",
        synthesizer: "синтезатор",
        sampler: "семплер",
        harpsichord: "клавесин",
        "drum kit": "ударна установка",
        "drum machine": "драм-машина",
        timpani: "литаври",
        tabla: "табла",
        marimba: "маримба",
        glockenspiel: "дзвіночки",
        vibraphone: "вібрафон",
        steelpan: "сталевий барабан",
        orchestra: "оркестр",
        brass: "мідні духові",
        "french horn": "валторна",
        trumpet: "труба",
        trombone: "тромбон",
        "string section": "струнні",
        violin: "скрипка",
        cello: "віолончель",
        "double bass": "контрабас",
        flute: "флейта",
        saxophone: "саксофон",
        clarinet: "кларнет",
        harp: "арфа",
        harmonica: "губна гармоніка",
        accordion: "акордеон",
        bagpipes: "волинка",
        scratching: "скретч",
        // More genres (apps/ai-worker/app/core/genres.py) and styles only older analyses hold
        electronic: "електроніка",
        house: "хаус",
        techno: "техно",
        dubstep: "дабстеп",
        "drum and bass": "драм-н-бейс",
        ambient: "ембієнт",
        trance: "транс",
        "r&b": "R&B",
        soul: "соул",
        funk: "фанк",
        folk: "фолк",
        punk: "панк",
        opera: "опера",
        ska: "ска",
        soundtrack: "саундтрек",
        latin: "латино",
        "video game music": "ігрова музика",
        christmas: "різдвяна",
        lullaby: "колискова",
    },
    en: { hiphop: "hip-hop", "r&b": "R&B" },
};

function ownLookup(dict: Record<string, string>, key: string): string | undefined {
    return Object.hasOwn(dict, key) ? dict[key] : undefined;
}

/** Human-readable label of a tag value (mood, theme, instrument, style, language code). */
export function formatValueLabel(language: Language, value: string | undefined): string {
    if (!value) return "";
    const lower = value.toLowerCase();
    return (
        ownLookup(LANGUAGE_NAMES[language], value) ??
        ownLookup(LANGUAGE_NAMES[language], lower) ??
        ownLookup(VALUE_LABELS[language], value) ??
        ownLookup(VALUE_LABELS[language], lower) ??
        value
    );
}

/** `formatValueLabel` in the interface language. */
export function useValueLabel() {
    const language = useSettingsStore((s) => s.language);
    return useCallback(
        (value: string | undefined): string => formatValueLabel(language, value),
        [language]
    );
}

/** Listening time in the interface language ("1 год 5 хв" / "1 h 5 min"). */
export function useListeningTime() {
    const t = useT();
    return useCallback(
        (ms: number) => formatListeningTime(ms, { h: t("time.h"), min: t("time.min") }),
        [t]
    );
}
