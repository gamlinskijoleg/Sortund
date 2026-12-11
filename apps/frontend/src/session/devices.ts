/**
 * Device list helpers (REQ 8): what this phone reports about itself to the server, and how a
 * signed-in session is shown in the list. Pure logic, tested in test/session/devices.test.ts.
 */

export type DeviceType = "phone" | "tablet" | "desktop" | "unknown";

/** Numbers of expo-device's DeviceType enum. */
const DEVICE_TYPES: Record<number, DeviceType> = {
    0: "unknown",
    1: "phone",
    2: "tablet",
    3: "desktop",
    4: "unknown", // TV
};

export interface DeviceFacts {
    brand: string | null;
    modelName: string | null;
    osName: string | null;
    osVersion: string | null;
    deviceType: number | null;
}

/**
 * HTTP header values allow only visible ASCII on Android (OkHttp throws otherwise), so anything
 * else is dropped; the result is cut to `max` characters.
 */
function headerText(text: string, max: number): string {
    return text
        .replace(/\s+/g, " ")
        .replace(/[^\x20-\x7E]/g, "")
        .replace(/ {2,}/g, " ")
        .trim()
        .slice(0, max)
        .trim();
}

/** "Samsung SM-S918B", "Pixel 8 Pro": the brand is added when the model name lacks it. */
export function deviceModelLabel(brand: string | null, modelName: string | null): string {
    const model = modelName?.trim() ?? "";
    const maker = brand?.trim() ?? "";
    if (!maker) return model;
    if (!model) return maker;
    if (model.toLowerCase().includes(maker.toLowerCase())) return model;
    // Google phones are known by the model alone ("Pixel 8"), brand-prefixed names read worse.
    if (maker.toLowerCase() === "google") return model;
    return `${maker[0]!.toUpperCase()}${maker.slice(1)} ${model}`;
}

/** Headers sent with every request so the server can name this session in the device list. */
export function deviceHeaderValues(facts: DeviceFacts): Record<string, string> {
    const headers: Record<string, string> = {};
    const model = headerText(deviceModelLabel(facts.brand, facts.modelName), 100);
    const os = headerText([facts.osName, facts.osVersion].filter(Boolean).join(" "), 60);
    if (model) headers["X-Device-Model"] = model;
    if (os) headers["X-Device-OS"] = os;
    headers["X-Device-Type"] = DEVICE_TYPES[facts.deviceType ?? 0] ?? "unknown";
    return headers;
}

/** Whole hours (rounded up) until `iso`; 0 once it has passed or when it cannot be read. */
export function hoursUntil(iso: string, now: number): number {
    const at = Date.parse(iso);
    if (Number.isNaN(at) || at <= now) return 0;
    return Math.ceil((at - now) / 3_600_000);
}

export type LastSeen =
    | { unit: "now" }
    | { unit: "minutes" | "hours" | "days"; n: number }
    | { unit: "date"; ms: number };

/** "just now", "15 min ago", "2 h ago", "9 days ago", then the date (after 30 days). */
export function lastSeen(iso: string, now: number): LastSeen {
    const at = Date.parse(iso);
    if (Number.isNaN(at)) return { unit: "now" };
    const minutes = Math.floor(Math.max(0, now - at) / 60_000);
    if (minutes < 5) return { unit: "now" };
    if (minutes < 60) return { unit: "minutes", n: minutes };
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return { unit: "hours", n: hours };
    const days = Math.floor(hours / 24);
    if (days <= 30) return { unit: "days", n: days };
    return { unit: "date", ms: at };
}
