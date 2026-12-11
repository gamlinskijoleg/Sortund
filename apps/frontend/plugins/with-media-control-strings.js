// Ukrainian texts for the media notification of expo-media-control: the accessibility labels of
// the favourite (heart) button and the name of the notification channel in the system settings.
//
// The library ships English string resources and lets apps override them. They are written to
// their own resource file in values-uk, so Android picks them when the phone's language is
// Ukrainian and no other file has to be merged.
const fs = require("node:fs");
const path = require("node:path");
const { withDangerousMod } = require("expo/config-plugins");

const STRINGS = {
    expo_media_control_notification_channel_name: "Відтворення музики",
    expo_media_control_add_favorite: "Додати в улюблене",
    expo_media_control_remove_favorite: "Прибрати з улюбленого",
};

const escapeXml = (text) =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/'/g, "\\'");

module.exports = function withMediaControlStrings(config) {
    return withDangerousMod(config, [
        "android",
        (cfg) => {
            const dir = path.join(
                cfg.modRequest.platformProjectRoot,
                "app",
                "src",
                "main",
                "res",
                "values-uk"
            );
            fs.mkdirSync(dir, { recursive: true });
            const items = Object.entries(STRINGS)
                .map(([name, text]) => `    <string name="${name}">${escapeXml(text)}</string>`)
                .join("\n");
            fs.writeFileSync(
                path.join(dir, "media_control_strings.xml"),
                `<?xml version="1.0" encoding="utf-8"?>\n` +
                    // The English originals live in the library, not in the app's values/, so
                    // Android lint (lintVitalRelease) would call these "extra translations".
                    `<resources xmlns:tools="http://schemas.android.com/tools" tools:ignore="ExtraTranslation">\n${items}\n</resources>\n`
            );
            return cfg;
        },
    ]);
};
