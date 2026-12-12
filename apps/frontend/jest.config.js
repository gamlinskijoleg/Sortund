import baseConfig from "@repo/jest-config/index.js";

/** @type {import('jest').Config} */
export default {
    ...baseConfig,
    preset: "jest-expo",
    setupFilesAfterEnv: ["<rootDir>/test/setup/expo-lazy-globals.ts"],
    // Native-only modules imported by code under test (the HTTP client sends device headers).
    moduleNameMapper: { "^expo-device$": "<rootDir>/test/mocks/expo-device.ts" },
};
