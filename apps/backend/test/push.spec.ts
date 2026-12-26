import { ConfigService } from "@nestjs/config";
import { PushService } from "../src/analysis/push.service";

/** Pushes are a courtesy: a failed one must not break the queue, and a dead token must be forgotten. */
describe("PushService", () => {
    const fetchMock = vi.fn<typeof fetch>();
    beforeEach(() => {
        vi.stubGlobal("fetch", fetchMock);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    const TOKEN = "ExponentPushToken[abc]";
    const push = new PushService(
        new ConfigService({ EXPO_PUSH_URL: "https://push.test/send", EXPO_ACCESS_TOKEN: "expo" })
    );
    const answer = (body: unknown, status = 200) =>
        fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
    const forget = vi.fn<() => Promise<void>>();

    it("sends the message to the device", async () => {
        answer({ data: { status: "ok" } });

        expect(await push.send(TOKEN, "Sortund", "2 ready", { done: 2 }, forget)).toBe(true);

        const [url, init] = fetchMock.mock.lastCall ?? [];
        const request = new Request(url ?? "", init);
        expect(request.headers.get("Authorization")).toBe("Bearer expo");
        expect(await request.json()).toMatchObject({
            to: TOKEN,
            title: "Sortund",
            body: "2 ready",
            data: { done: 2 },
        });
        expect(forget).not.toHaveBeenCalled();
    });

    it.each([
        ["one ticket", { data: { status: "error", details: { error: "DeviceNotRegistered" } } }],
        ["a list", { data: [{ status: "error", details: { error: "DeviceNotRegistered" } }] }],
    ])("forgets the token of an uninstalled app (%s)", async (_shape, body) => {
        answer(body);

        expect(await push.send(TOKEN, "t", "b", {}, forget)).toBe(false);

        expect(forget).toHaveBeenCalledTimes(1);
    });

    it("keeps the token when Expo fails for another reason", async () => {
        answer({ data: { status: "error", details: { error: "MessageRateExceeded" } } });
        expect(await push.send(TOKEN, "t", "b", {}, forget)).toBe(false);
        answer({ errors: [] }, 503);
        expect(await push.send(TOKEN, "t", "b", {}, forget)).toBe(false);
        fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
        expect(await push.send(TOKEN, "t", "b", {}, forget)).toBe(false);

        expect(forget).not.toHaveBeenCalled();
    });

    it("never calls Expo with something that is not its token", async () => {
        expect(await push.send("https://evil.test", "t", "b")).toBe(false);

        expect(fetchMock).not.toHaveBeenCalled();
    });
});
