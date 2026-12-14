import { config } from "@repo/eslint-config/base";
import expoConfig from "eslint-config-expo/flat.js";

export default [
    { ignores: [".expo/**", "expo-env.d.ts"] },
    ...config(import.meta.dirname),
    ...expoConfig,
    // Expo config plugins are CommonJS that Node runs at prebuild time.
    { files: ["plugins/**/*.js"], rules: { "@typescript-eslint/no-require-imports": "off" } },
    // TypeScript already checks imported names; eslint-plugin-import's copy of that check misreads
    // re-exported enums (e.g. Notifications.AndroidImportance) and is recommended off for TS.
    { files: ["**/*.ts", "**/*.tsx"], rules: { "import/namespace": "off", "import/named": "off" } },
];
