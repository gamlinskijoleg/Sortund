// Root files and the shared packages; each app has its own eslint.config.mjs.
import { config } from "@repo/eslint-config/base";

export default [{ ignores: ["apps/**"] }, ...config(import.meta.dirname)];
