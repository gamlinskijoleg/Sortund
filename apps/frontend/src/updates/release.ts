/** Pure helpers for the in-app updater (no React Native imports, unit-tested). */
import { z } from "zod";

export type ReleaseInfo = {
    versionCode: number;
    versionName: string;
    apkUrl: string;
    sizeBytes: number;
    notes: string;
    publishedAt: string;
};

/** The fields of a GitHub "latest release" answer the updater uses. */
const githubReleaseSchema = z.object({
    tag_name: z.string().optional(),
    body: z.string().nullish(),
    published_at: z.string().nullish(),
    draft: z.boolean().optional(),
    prerelease: z.boolean().optional(),
    assets: z
        .array(z.object({ name: z.string(), browser_download_url: z.string(), size: z.number() }))
        .optional(),
});

/** CI tags releases as `android-v1.0.<versionCode>` (versionCode = workflow run number + 100). */
const TAG_RE = /^android-v(\d+)\.(\d+)\.(\d+)$/;

/** The APK release described by a GitHub API answer; null when it is not an installable release. */
export function parseRelease(json: unknown): ReleaseInfo | null {
    const parsed = githubReleaseSchema.safeParse(json);
    if (!parsed.success) return null;
    const release = parsed.data;
    if (!release.tag_name || release.draft || release.prerelease) return null;
    const match = TAG_RE.exec(release.tag_name);
    if (!match) return null;
    const apk = release.assets?.find((a) => a.name.toLowerCase().endsWith(".apk"));
    if (!apk) return null;
    return {
        versionCode: Number(match[3]),
        versionName: `${match[1]}.${match[2]}.${match[3]}`,
        apkUrl: apk.browser_download_url,
        sizeBytes: apk.size,
        notes: (release.body ?? "").trim(),
        publishedAt: release.published_at ?? "",
    };
}

/** True when the release is newer than the installed build (versionCode as reported by Android). */
export function isNewer(
    release: ReleaseInfo,
    installedVersionCode: string | number | null | undefined
): boolean {
    const installed = Number(installedVersionCode);
    if (!Number.isFinite(installed) || installed <= 0) return false;
    return release.versionCode > installed;
}

/** Conventional Commits prefix such as `feat(frontend): ` or `fix!: `. */
const COMMIT_PREFIX_RE = /^[a-z]+(\([^)]*\))?!?:\s*/i;

/**
 * One readable sentence for the dialog: the commit subject from the CI release notes, without
 * Markdown emphasis, the CI boilerplate lines and the Conventional Commits prefix.
 */
export function shortNotes(notes: string): string {
    const subject = notes
        .split(/\r?\n/)
        .map((l) => l.replace(/[*_`#>]/g, "").trim())
        .find((l) => l && !/^android apk built from/i.test(l) && !/^download /i.test(l));
    if (!subject) return "";
    const text = subject.replace(COMMIT_PREFIX_RE, "").replace(/\s+/g, " ").trim();
    return text.charAt(0).toUpperCase() + text.slice(1);
}

export function formatMegabytes(bytes: number): string {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
