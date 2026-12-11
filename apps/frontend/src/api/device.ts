import * as Device from "expo-device";

import { deviceHeaderValues } from "../session/devices";

let cached: Record<string, string> | null = null;

/** This phone's model and OS as request headers (read once; they do not change while running). */
export function deviceHeaders(): Record<string, string> {
    cached ??= deviceHeaderValues({
        brand: Device.brand,
        modelName: Device.modelName,
        osName: Device.osName,
        osVersion: Device.osVersion,
        deviceType: Device.deviceType,
    });
    return cached;
}
