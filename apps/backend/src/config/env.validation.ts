import { z } from "zod";
import { DURATION_PATTERN } from "../auth/duration";

const port = z.coerce.number().int().min(1).max(65_535);

/** Environment of the backend; unknown variables are kept (ConfigService may read them). */
export const envSchema = z
    .looseObject({
        NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
        PORT: port.default(3000),

        DATABASE_URL: z
            .string({ error: "DATABASE_URL is required" })
            .regex(
                /^postgres(ql)?:\/\//,
                "DATABASE_URL must be a postgres:// or postgresql:// URL"
            ),

        JWT_SECRET: z
            .string({ error: "JWT_SECRET is required" })
            .min(32, "JWT_SECRET must be at least 32 characters long"),
        JWT_EXPIRES_IN: z.string().regex(DURATION_PATTERN).default("15m"),

        JWT_REFRESH_SECRET: z
            .string({ error: "JWT_REFRESH_SECRET is required" })
            .min(32, "JWT_REFRESH_SECRET must be at least 32 characters long"),
        JWT_REFRESH_EXPIRES_IN: z.string().regex(DURATION_PATTERN).default("90d"),

        // ── AI worker ────────────────────────────────────────────────────────────
        AI_WORKER_URL: z.url().default("http://localhost:8000"),
        AI_WORKER_TOKEN: z.string().default(""),
        ANALYSIS_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
        ANALYSIS_POLL_INTERVAL_MS: z.coerce.number().int().min(100).default(1000),
        /** Disable the in-process queue consumer (e.g. in tests). */
        ANALYSIS_PROCESSOR_ENABLED: z.stringbool().default(true),

        // ── Users ────────────────────────────────────────────────────────────────
        /** Port of the admin panel, admin API and Swagger; publish it to the tailnet only. */
        ADMIN_PORT: port.default(3001),
        DEFAULT_MONTHLY_ANALYSIS_LIMIT: z.coerce.number().int().min(0).default(100),
        /** Comma-separated e-mails that are promoted to admin on startup / registration. */
        ADMIN_EMAILS: z.string().default(""),

        // ── Push notifications (Expo) ────────────────────────────────────────────
        EXPO_PUSH_URL: z.url().default("https://exp.host/--/api/v2/push/send"),
        EXPO_ACCESS_TOKEN: z.string().default(""),
    })
    .refine((env) => env.JWT_SECRET !== env.JWT_REFRESH_SECRET, {
        path: ["JWT_REFRESH_SECRET"],
        message: "JWT_REFRESH_SECRET must differ from JWT_SECRET",
    })
    .refine((env) => env.PORT !== env.ADMIN_PORT, {
        path: ["ADMIN_PORT"],
        message: "ADMIN_PORT must differ from PORT",
    });

/** `ConfigModule` validator: every problem at once, one per line. */
export function validateEnv(config: Record<string, unknown>): z.output<typeof envSchema> {
    const parsed = envSchema.safeParse(config);
    if (!parsed.success) {
        throw new Error(`Invalid environment:\n${z.prettifyError(parsed.error)}`);
    }
    return parsed.data;
}
