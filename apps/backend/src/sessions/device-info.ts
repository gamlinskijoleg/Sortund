import { isOneOf } from "../common/types/narrowing";

/** Request headers the app sends so a session can be shown as a named device. */
export const DEVICE_MODEL_HEADER = "x-device-model";
export const DEVICE_OS_HEADER = "x-device-os";
export const DEVICE_TYPE_HEADER = "x-device-type";

export const DEVICE_TYPES = ["phone", "tablet", "desktop", "unknown"] as const;
export type DeviceType = (typeof DEVICE_TYPES)[number];

export interface DeviceInfo {
    deviceModel: string | null;
    deviceOs: string | null;
    deviceType: DeviceType | null;
}

type Headers = Record<string, string | string[] | undefined>;

/**
 * Header text cut to `max` characters, without control characters and repeated spaces;
 * null when absent or empty. The value is client-controlled and is shown back to the user only.
 */
function cleanText(value: string | string[] | undefined, max: number): string | null {
    const raw = Array.isArray(value) ? value[0] : value;
    if (typeof raw !== "string") return null;
    const text = raw
        .replace(/\p{Cc}/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, max)
        .trim();
    return text || null;
}

/** Device fields of a login, registration or token refresh request. */
export function deviceInfoFromHeaders(headers: Headers): DeviceInfo {
    const type = cleanText(headers[DEVICE_TYPE_HEADER], 20);
    return {
        deviceModel: cleanText(headers[DEVICE_MODEL_HEADER], 100),
        deviceOs: cleanText(headers[DEVICE_OS_HEADER], 60),
        deviceType: isOneOf(DEVICE_TYPES, type) ? type : null,
    };
}
