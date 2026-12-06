import { Alert } from "react-native";
import type { MusicTrack } from "../../data/types";
import type { TranslationKey } from "../../i18n";
import { shareTaggedCopy, writeTagsToFile } from "../../library/tag-writer";

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

/**
 * Writes the track's tags into its file (REQ 42) and reports the outcome. Android asks the user
 * before another app's file is changed; without that dialog (older Android) a tagged copy is
 * offered for sharing instead.
 */
export async function writeTagsWithFeedback(track: MusicTrack, t: Translate): Promise<void> {
    const failed = (error: unknown) =>
        Alert.alert(t("common.error"), t("track.writeTagsFailed", { error: String(error) }));
    try {
        const outcome = await writeTagsToFile(track);
        if (outcome.kind === "written") {
            Alert.alert(t("common.done"), t("track.writeTagsDone"));
        } else if (outcome.kind === "unsupported") {
            Alert.alert(t("common.error"), t("track.writeTagsMp3Only"));
        } else if (outcome.kind === "denied") {
            Alert.alert(t("track.writeTags"), t("track.writeTagsDenied"));
        } else {
            Alert.alert(t("track.writeTags"), t("track.writeTagsCopy"), [
                { text: t("common.cancel"), style: "cancel" },
                {
                    text: t("common.share"),
                    onPress: () => void shareTaggedCopy(outcome.uri).catch(failed),
                },
            ]);
        }
    } catch (error) {
        failed(error);
    }
}
