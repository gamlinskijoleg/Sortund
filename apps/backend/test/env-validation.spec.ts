import { validateEnv } from "../src/config/env.validation";

const required = {
    DATABASE_URL: "postgres://db",
    JWT_SECRET: "a".repeat(32),
    JWT_REFRESH_SECRET: "b".repeat(32),
};

describe("validateEnv", () => {
    it("converts strings and fills defaults like the previous Joi schema", () => {
        const config = validateEnv({
            ...required,
            PORT: "3005",
            ANALYSIS_PROCESSOR_ENABLED: "false",
        });
        expect(config).toMatchObject({
            PORT: 3005,
            ADMIN_PORT: 3001,
            ANALYSIS_PROCESSOR_ENABLED: false,
            JWT_EXPIRES_IN: "15m",
            AI_WORKER_TOKEN: "",
        });
    });

    it("keeps variables it does not know", () => {
        expect(validateEnv({ ...required, HOME: "/root" })).toMatchObject({ HOME: "/root" });
    });

    it("reports every problem at once", () => {
        expect(() => validateEnv({ JWT_SECRET: "short", JWT_EXPIRES_IN: "15 minutes" })).toThrow(
            /DATABASE_URL is required[\s\S]*at least 32 characters[\s\S]*JWT_EXPIRES_IN/
        );
    });
});

it("accepts both postgres:// and postgresql:// database URLs", () => {
    for (const url of ["postgres://db", "postgresql://db"]) {
        expect(validateEnv({ ...required, DATABASE_URL: url }).DATABASE_URL).toBe(url);
    }
    expect(() => validateEnv({ ...required, DATABASE_URL: "mysql://db" })).toThrow(/postgres/);
});

it("rejects identical access and refresh JWT secrets, zero durations, and colliding ports", () => {
    const same = "x".repeat(32);
    expect(() => validateEnv({ ...required, JWT_SECRET: same, JWT_REFRESH_SECRET: same })).toThrow(
        /JWT_REFRESH_SECRET/
    );
    expect(() => validateEnv({ ...required, JWT_EXPIRES_IN: "0s" })).toThrow(/JWT_EXPIRES_IN/);
    expect(() => validateEnv({ ...required, PORT: "3000", ADMIN_PORT: "3000" })).toThrow(
        /ADMIN_PORT/
    );
});
