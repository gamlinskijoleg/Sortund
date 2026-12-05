// Debug builds as a separate app next to the release one.
//
// Release APKs (CI) are signed with the release key and installed as `com.sortund`. A local debug
// build is signed with the debug keystore, so it cannot be installed over the release app without
// uninstalling it (and losing its local library). This plugin gives the debug build type its own
// application id `com.sortund.dev` and the label "Sortund Dev", so both apps can live on one phone.
// `expo run:android` needs `--app-id com.sortund.dev` to launch it (see the `dev` script).
const fs = require("fs");
const path = require("path");
const { withAppBuildGradle, withDangerousMod } = require("expo/config-plugins");

const MARKER = "// with-dev-variant";
const DEV_LABEL = "Sortund Dev";

module.exports = function withDevVariant(config) {
    config = withAppBuildGradle(config, (cfg) => {
        let gradle = cfg.modResults.contents;
        if (gradle.includes(MARKER)) return cfg;

        gradle = gradle.replace(
            /(buildTypes \{\s*debug \{\n)/,
            `$1            ${MARKER}\n            applicationIdSuffix ".dev"\n`
        );
        if (!gradle.includes(MARKER)) {
            throw new Error("with-dev-variant: could not patch android/app/build.gradle");
        }
        cfg.modResults.contents = gradle;
        return cfg;
    });

    return withDangerousMod(config, [
        "android",
        (cfg) => {
            // Resources in src/debug override src/main for the debug build only.
            const dir = path.join(cfg.modRequest.platformProjectRoot, "app/src/debug/res/values");
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(
                path.join(dir, "strings.xml"),
                `<resources>\n    <string name="app_name">${DEV_LABEL}</string>\n</resources>\n`
            );
            return cfg;
        },
    ]);
};
