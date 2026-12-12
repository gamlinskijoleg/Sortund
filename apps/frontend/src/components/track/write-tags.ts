import type { MusicTrack } from "../../data/types";
import type { TranslationKey } from "../../i18n";
import { shareTaggedCopy, writeTagsToFile } from "../../library/tag-writer";
import { showToast, showDialog } from "../../feedback/feedback-store";

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

/**
 * Writes the track's tags into its file and reports the outcome. Android asks the user
 * before another app's file is changed; without that dialog (older Android) a tagged copy is
 * offered for sharing instead.
 */
export async function writeTagsWithFeedback(track: MusicTrack, t: Translate): Promise<void> {
    const failed = (error: unknown) =>
        showToast(t("track.writeTagsFailed", { error: String(error) }), "error");
    try {
        const outcome = await writeTagsToFile(track);
        if (outcome.kind === "written") {
            showToast(t("track.writeTagsDone"), "success");
        } else if (outcome.kind === "unsupported") {
            showToast(t("track.writeTagsMp3Only"), "error");
        } else if (outcome.kind === "denied") {
            showToast(t("track.writeTagsDenied"));
        } else {
            showDialog({
                title: t("track.writeTags"),
                message: t("track.writeTagsCopy"),
                buttons: [
                    { label: t("common.cancel"), style: "cancel" },
                    {
                        label: t("common.share"),
                        onPress: () => void shareTaggedCopy(outcome.uri).catch(failed),
                    },
                ],
            });
        }
    } catch (error) {
        failed(error);
    }
}
