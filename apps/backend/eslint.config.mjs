import { config } from "@repo/eslint-config/base";
import globals from "globals";

export default [
    ...config(import.meta.dirname),
    // The admin panel is a plain browser script served as is.
    {
        files: ["public/**/*.js"],
        languageOptions: { globals: globals.browser, sourceType: "script" },
    },
];
