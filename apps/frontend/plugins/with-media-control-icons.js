// The heart of the media notification, drawn to match the system's own buttons on every phone.
//
// Android has no system heart, so the player shows the picture the app sends. Media3's one fills its
// whole 24dp box: HyperOS stretches it to about 40dp, where it is blurry and twice the size of
// previous/next. This one has an empty margin, which keeps the heart as big as its neighbours.
//
// An app resource replaces a library resource with the same name and qualifiers.
const fs = require("node:fs");
const path = require("node:path");
const { withDangerousMod } = require("expo/config-plugins");

const HEART = "M48,31.4A13.55,13.55 0 1 1 68,49.6L48,69.6L28,49.6A13.55,13.55 0 1 1 48,31.4Z";

const FILL_COLORS = {
    media3_icon_heart_filled: "@android:color/white",
    media3_icon_heart_unfilled: "@android:color/transparent",
};

// Since Android 12 the player scales a large picture down; on HyperOS 96dp comes out smooth and 48dp
// jagged. Android 11 draws the picture unscaled and needs the exact 24dp.
const SIZES = { "drawable-anydpi-v21": 24, "drawable-anydpi-v31": 96 };

const heartXml = (size, fillColor) => `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="${size}dp"
    android:height="${size}dp"
    android:viewportWidth="96"
    android:viewportHeight="96">
    <path
        android:pathData="${HEART}"
        android:fillColor="${fillColor}"
        android:strokeColor="@android:color/white"
        android:strokeWidth="6"
        android:strokeLineJoin="round" />
</vector>
`;

module.exports = function withMediaControlIcons(config) {
    return withDangerousMod(config, [
        "android",
        (cfg) => {
            const res = path.join(cfg.modRequest.platformProjectRoot, "app/src/main/res");
            for (const [folder, size] of Object.entries(SIZES)) {
                fs.mkdirSync(path.join(res, folder), { recursive: true });
                for (const [name, fillColor] of Object.entries(FILL_COLORS)) {
                    fs.writeFileSync(
                        path.join(res, folder, `${name}.xml`),
                        heartXml(size, fillColor)
                    );
                }
            }
            return cfg;
        },
    ]);
};
