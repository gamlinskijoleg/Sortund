import { ConfigService } from "@nestjs/config";
import { AiWorkerClient, WorkerError } from "../src/ai-worker/ai-worker.client";

/** The contract with the Python worker: what is sent, and what a bad answer turns into. */
describe("AiWorkerClient", () => {
    const fetchMock = vi.fn<typeof fetch>();
    beforeEach(() => {
        vi.stubGlobal("fetch", fetchMock);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    const client = (env: Record<string, string> = {}) =>
        new AiWorkerClient(new ConfigService({ AI_WORKER_URL: "http://worker:8000/", ...env }));
    const answer = (body: unknown, status = 200) =>
        fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
    /** The last request as the worker would receive it. */
    const sent = () => {
        const [url, init] = fetchMock.mock.lastCall ?? [];
        return new Request(url ?? "", init);
    };
    const audio = Buffer.from("audio");

    it("signs requests with the shared token when one is configured", async () => {
        answer([]);
        await client({ AI_WORKER_TOKEN: "shared" }).listModels();
        expect(sent().url).toBe("http://worker:8000/v1/genre-models");
        expect(sent().headers.get("X-Worker-Token")).toBe("shared");

        answer([]);
        await client().listModels();
        expect(sent().headers.has("X-Worker-Token")).toBe(false);
    });

    it("sends the fragment with what is already known, so the worker does not ask Shazam again", async () => {
        const recognition = { artist: "Muse", title: "Starlight", year: 2006 };
        answer({
            fingerprint: "f",
            model_version: "v2",
            genre: "rock",
            embedding: [],
            features: [],
            processing_ms: 1,
            lyrics: "kept although the backend does not know this field",
        });

        const result = await client().analyze(audio, "a song.mp3", {
            modelVersion: "v2",
            fingerprint: "f",
            recognition,
            hint: { artist: "muse", title: "starlight" },
        });

        const form = await sent().formData();
        const file = form.get("file");
        expect(file instanceof File && [file.name, await file.text()]).toEqual([
            "a song.mp3",
            "audio",
        ]);
        form.delete("file");
        expect(Object.fromEntries(form)).toEqual({
            model_version: "v2",
            fingerprint: "f",
            skip_recognition: "true",
            skip_themes: "true",
            recognition: JSON.stringify(recognition),
            artist_hint: "muse",
            title_hint: "starlight",
        });
        expect(result).toHaveProperty("lyrics");
    });

    it("asks for the themes of the lyrics on their own", async () => {
        const themes = [{ label: "love", confidence: 0.9 }];
        answer({ themes });

        expect(await client().themes("All you need is love")).toEqual(themes);

        expect(sent().url).toBe("http://worker:8000/v1/themes");
        expect(await sent().json()).toEqual({ lyrics: "All you need is love" });
    });

    it("reports an unreachable worker as 503", async () => {
        fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));

        await expect(client().fingerprint(audio, "song.mp3")).rejects.toMatchObject({
            status: 503,
        });
    });

    it("refuses an answer of the wrong shape instead of caching it for everyone", async () => {
        answer({ fingerprint: 42, recognition: null });

        const error: unknown = await client()
            .fingerprint(audio, "song.mp3")
            .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(WorkerError);
        expect(error).toMatchObject({ status: 502 });
    });

    it.each([
        [
            "FastAPI's message",
            JSON.stringify({ detail: "Model version not found." }),
            "Model version not found.",
        ],
        [
            "FastAPI's validation list",
            JSON.stringify({ detail: [{ msg: "too short" }] }),
            '[{"msg":"too short"}]',
        ],
        ["a proxy's HTML page", "<html>502 Bad Gateway</html>", "<html>502 Bad Gateway</html>"],
    ])("keeps the reason of a failure: %s", async (_case, body, detail) => {
        fetchMock.mockResolvedValueOnce(new Response(body, { status: 422 }));

        await expect(client().exportModel("v2")).rejects.toMatchObject({ status: 422, detail });
    });
});
