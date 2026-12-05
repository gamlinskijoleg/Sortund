import type { AuthErrorCode } from "../store/useAuthStore";
import type { TranslationKey } from ".";

/** Message of each auth failure (sign-in form, sign-out on all devices). */
export const AUTH_ERROR_KEYS: Record<AuthErrorCode, TranslationKey> = {
    invalidCredentials: "auth.invalidCredentials",
    emailTaken: "auth.emailTaken",
    blocked: "auth.blocked",
    network: "auth.network",
    weakPassword: "auth.weakPassword",
    invalidEmail: "auth.invalidEmail",
    tooManyAttempts: "auth.tooManyAttempts",
    server: "auth.serverError",
    unknown: "auth.serverError",
};
