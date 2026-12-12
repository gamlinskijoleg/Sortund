/**
 * Expo installs some globals (URL, structuredClone, fetch...) as lazy getters that `require` their
 * module on first read. Jest 30 forbids `require` outside test code, and these globals are first
 * read by Jest itself after a test file has finished, which fails the whole suite. Reading them
 * here, while `require` is still allowed, replaces the getters with the real values.
 */
const LAZY_EXPO_GLOBALS = [
    "TextDecoderStream",
    "TextEncoderStream",
    "URL",
    "URLSearchParams",
    "DOMException",
    "__ExpoImportMetaRegistry",
    "structuredClone",
    "fetch",
] as const;

for (const name of LAZY_EXPO_GLOBALS) Reflect.get(globalThis, name);
