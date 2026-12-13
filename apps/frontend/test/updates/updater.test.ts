const mockInstalled: { code: string | null } = { code: "150" };
const mockDownload = jest.fn<Promise<{ contentUri: string } | null>, []>();
const mockStartActivity = jest.fn<Promise<void>, unknown[]>();

jest.mock("expo-application", () => ({
    nativeApplicationVersion: "1.0.150",
    get nativeBuildVersion() {
        return mockInstalled.code;
    },
}));
jest.mock("expo-file-system", () => ({
    Paths: { cache: { uri: "file:///cache/" } },
    Directory: jest.fn().mockImplementation(() => ({
        exists: false,
        create: jest.fn(),
        delete: jest.fn(),
    })),
    File: Object.assign(
        jest.fn().mockImplementation(() => ({})),
        { createDownloadTask: () => ({ downloadAsync: () => mockDownload() }) }
    ),
}));
jest.mock("expo-intent-launcher", () => ({
    startActivityAsync: (...args: unknown[]) => mockStartActivity(...args),
}));
jest.mock("react-native", () => ({ Platform: { OS: "android" } }));
jest.mock("@/utils/logger", () => ({ log: { warn: jest.fn() } }));

// eslint-disable-next-line import/first
import { useUpdateStore } from "../../src/updates/updater";

function githubAnswer(versionCode: number) {
    return {
        tag_name: `android-v1.0.${versionCode}`,
        body: "feat: something",
        published_at: "2026-12-13T10:00:00Z",
        assets: [
            {
                name: `Sortund-1.0.${versionCode}.apk`,
                browser_download_url: "https://example.com/app.apk",
                size: 50_000_000,
            },
        ],
    };
}

function respond(status: number, body: unknown = {}) {
    globalThis.fetch = jest
        .fn<Promise<Response>, [RequestInfo | URL, RequestInit | undefined]>()
        .mockResolvedValue(new Response(JSON.stringify(body), { status }));
}

beforeEach(() => {
    mockInstalled.code = "150";
    useUpdateStore.setState({ status: "idle", release: null, visible: false, error: null });
    jest.clearAllMocks();
});

describe("update check", () => {
    it("offers a newer release", async () => {
        respond(200, githubAnswer(151));

        await useUpdateStore.getState().check();

        expect(useUpdateStore.getState()).toMatchObject({ status: "available", visible: true });
        expect(useUpdateStore.getState().release?.versionCode).toBe(151);
    });

    it("stays silent when the app is up to date, unless the user asked", async () => {
        respond(200, githubAnswer(150));

        await useUpdateStore.getState().check();
        expect(useUpdateStore.getState()).toMatchObject({ status: "upToDate", visible: false });

        await useUpdateStore.getState().check({ manual: true });
        expect(useUpdateStore.getState().visible).toBe(true);
    });

    it("treats a repository without releases as up to date", async () => {
        respond(404);

        await useUpdateStore.getState().check();

        expect(useUpdateStore.getState()).toMatchObject({ status: "upToDate", release: null });
    });

    it("never offers an update to a development build (no versionCode)", async () => {
        mockInstalled.code = null;
        respond(200, githubAnswer(999));

        await useUpdateStore.getState().check();

        expect(useUpdateStore.getState().status).toBe("upToDate");
    });

    it("shows a failed check only when the user asked for it", async () => {
        respond(500);

        await useUpdateStore.getState().check();
        expect(useUpdateStore.getState()).toMatchObject({ status: "error", visible: false });

        await useUpdateStore.getState().check({ manual: true });
        expect(useUpdateStore.getState()).toMatchObject({ status: "error", visible: true });
    });
});

describe("update install", () => {
    beforeEach(async () => {
        respond(200, githubAnswer(151));
        await useUpdateStore.getState().check();
    });

    it("downloads the APK and hands it to the system installer", async () => {
        mockDownload.mockResolvedValue({ contentUri: "content://apk" });

        await useUpdateStore.getState().install();

        expect(mockStartActivity).toHaveBeenCalledWith(
            "android.intent.action.VIEW",
            expect.objectContaining({
                data: "content://apk",
                type: "application/vnd.android.package-archive",
            })
        );
        expect(useUpdateStore.getState()).toMatchObject({ status: "available", progress: 1 });
    });

    it("reports a cancelled download", async () => {
        mockDownload.mockResolvedValue(null);

        await useUpdateStore.getState().install();

        expect(mockStartActivity).not.toHaveBeenCalled();
        expect(useUpdateStore.getState()).toMatchObject({
            status: "error",
            error: "Download was cancelled",
        });
    });
});
