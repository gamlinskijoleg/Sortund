import baseConfig from "@repo/jest-config/index.js";

/** @type {import('jest').Config} */
export default {
    ...baseConfig,
    preset: "jest-expo",
    // Native-only modules imported by code under test (the HTTP client sends device headers).
    moduleNameMapper: { "^expo-device$": "<rootDir>/test/mocks/expo-device.ts" },
};
