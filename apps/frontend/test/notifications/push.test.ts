/** Push registration (REQ 17): no pointless prompts, explicit "unavailable" without FCM. */
import { Platform } from "react-native";

jest.mock("@/utils/logger", () => ({
    log: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock("../../src/analysis/manager", () => ({ pollNow: jest.fn() }));
jest.mock("../../src/api/endpoints", () => ({
    authApi: { setPushToken: jest.fn(() => Promise.resolve()) },
}));
const mockConfig: { android?: { googleServicesFile?: string }; extra?: unknown } = {};
jest.mock("expo-constants", () => ({ __esModule: true, default: { expoConfig: mockConfig } }));
jest.mock("expo-notifications", () => ({
    setNotificationHandler: jest.fn(),
    setNotificationChannelAsync: jest.fn(() => Promise.resolve()),
    getPermissionsAsync: jest.fn(),
    requestPermissionsAsync: jest.fn(),
    getExpoPushTokenAsync: jest.fn(() => Promise.resolve({ data: "ExponentPushToken[x]" })),
    addNotificationReceivedListener: jest.fn(),
    AndroidImportance: { DEFAULT: 3 },
}));

/* eslint-disable @typescript-eslint/no-require-imports */
const Notifications = require("expo-notifications") as {
    getPermissionsAsync: jest.Mock;
    requestPermissionsAsync: jest.Mock;
    getExpoPushTokenAsync: jest.Mock;
};
const { authApi } = require("../../src/api/endpoints") as {
    authApi: { setPushToken: jest.Mock };
};
const { registerForPushNotifications } =
    require("../../src/notifications/push") as typeof import("../../src/notifications/push");
/* eslint-enable @typescript-eslint/no-require-imports */

describe("registerForPushNotifications", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        Object.defineProperty(Platform, "OS", { get: () => "android", configurable: true });
        mockConfig.android = { googleServicesFile: "./google-services.json" };
        mockConfig.extra = { eas: { projectId: "p" } };
        Notifications.getPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: true });
        Notifications.requestPermissionsAsync.mockResolvedValue({ granted: true });
    });

    it("does nothing (and asks nothing) when FCM is not configured", async () => {
        mockConfig.android = {};
        await expect(registerForPushNotifications({ askPermission: true })).resolves.toBe(
            "unavailable"
        );
        expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
        expect(Notifications.getExpoPushTokenAsync).not.toHaveBeenCalled();
    });

    it("does not prompt unless asked to (e.g. right after sign-in)", async () => {
        await expect(registerForPushNotifications({ askPermission: false })).resolves.toBe(
            "notAllowed"
        );
        expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
    });

    it("prompts when asked and registers the token", async () => {
        await expect(registerForPushNotifications({ askPermission: true })).resolves.toBe(
            "registered"
        );
        expect(authApi.setPushToken).toHaveBeenCalledWith("ExponentPushToken[x]");
    });

    it("registers without prompting when the permission was already granted", async () => {
        Notifications.getPermissionsAsync.mockResolvedValue({ granted: true });
        await expect(registerForPushNotifications({ askPermission: false })).resolves.toBe(
            "registered"
        );
        expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
    });

    it("reports a failed token request instead of throwing", async () => {
        Notifications.getPermissionsAsync.mockResolvedValue({ granted: true });
        Notifications.getExpoPushTokenAsync.mockRejectedValueOnce(new Error("FCM"));
        await expect(registerForPushNotifications({ askPermission: false })).resolves.toBe(
            "failed"
        );
    });
});
