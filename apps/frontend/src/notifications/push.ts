import * as Notifications from "expo-notifications";
import Constants from "expo-constants";
import { Platform } from "react-native";
import { authApi } from "../api/endpoints";
import { followJobsNow } from "../analysis/manager";
import { log } from "@/utils/logger";
import { isRecord } from "../utils/guards";

Notifications.setNotificationHandler({
    handleNotification: () =>
        Promise.resolve({
            shouldPlaySound: false,
            shouldSetBadge: false,
            shouldShowBanner: true,
            shouldShowList: true,
        }),
});

export type PushRegistration = "registered" | "unavailable" | "notAllowed" | "failed";

/**
 * Why this build cannot receive pushes, or null. Expo push tokens on Android come from FCM, which
 * needs `android.googleServicesFile` (google-services.json) in app.json; without it the token
 * request always fails, so asking for the permission would be pointless.
 */
export function pushUnavailableReason(): string | null {
    if (Platform.OS === "android" && !Constants.expoConfig?.android?.googleServicesFile)
        return "FCM is not configured (no google-services.json)";
    if (!easProjectId()) return "the EAS project id is missing";
    return null;
}

function easProjectId(): string | undefined {
    const eas: unknown = Constants.expoConfig?.extra?.eas;
    const fromExtra =
        isRecord(eas) && typeof eas.projectId === "string" ? eas.projectId : undefined;
    return fromExtra ?? Constants.easConfig?.projectId;
}

let reportedUnavailable = false;

/**
 * Registers the device for "analysis finished" pushes. The permission prompt is shown
 * only with `askPermission` (when the user starts an analysis), never right after sign-in.
 * Failures are non-fatal: the event stream still brings the results while the app is open.
 */
export async function registerForPushNotifications(options: {
    askPermission: boolean;
}): Promise<PushRegistration> {
    const unavailable = pushUnavailableReason();
    if (unavailable) {
        if (!reportedUnavailable) log.info(`Push notifications are disabled: ${unavailable}`);
        reportedUnavailable = true;
        return "unavailable";
    }
    try {
        if (Platform.OS === "android") {
            // Android 13+ shows the permission prompt only once a channel exists.
            await Notifications.setNotificationChannelAsync("analysis", {
                name: "Analysis",
                importance: Notifications.AndroidImportance.DEFAULT,
            });
        }
        const current = await Notifications.getPermissionsAsync();
        if (!current.granted) {
            if (!options.askPermission || !current.canAskAgain) return "notAllowed";
            if (!(await Notifications.requestPermissionsAsync()).granted) return "notAllowed";
        }
        const token = await Notifications.getExpoPushTokenAsync({ projectId: easProjectId() });
        await authApi.setPushToken(token.data);
        log.debug("Push token registered");
        return "registered";
    } catch (error) {
        log.warn("Push registration failed", error);
        return "failed";
    }
}

/** When a push arrives the job statuses are refreshed immediately. */
export function listenForAnalysisPushes() {
    const sub = Notifications.addNotificationReceivedListener((n) => {
        if (n.request.content.data?.type === "analysis_finished") followJobsNow();
    });
    return () => sub.remove();
}
