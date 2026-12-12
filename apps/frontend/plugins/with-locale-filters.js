// Keeps only the app's own languages in the APK's resources.
//
// Android libraries (AndroidX, Material, Play services) ship their strings in 80+ locales, which
// made resources.arsc about 2 MB. The app itself is translated into English and Ukrainian only, so
// the other locales are never shown. Default resources (values/) are always kept.
// AGP 9 replaced defaultConfig.resourceConfigurations with androidResources.localeFilters.
const { withAppBuildGradle } = require("expo/config-plugins");

const LOCALES = ["en", "uk"];
const MARKER = "// with-locale-filters";

module.exports = function withLocaleFilters(config) {
    return withAppBuildGradle(config, (cfg) => {
        if (cfg.modResults.contents.includes(MARKER)) return cfg;
        const list = LOCALES.map((l) => `"${l}"`).join(", ");
        cfg.modResults.contents = cfg.modResults.contents.replace(
            /^android \{$/m,
            `android {\n    ${MARKER}\n    androidResources { localeFilters.addAll([${list}]) }`
        );
        return cfg;
    });
};
