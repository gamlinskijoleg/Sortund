import { ConfigService } from "@nestjs/config";
import { AiWorkerClient, WorkerError } from "../src/ai-worker/ai-worker.client";

describe("AiWorkerClient", () => {
    const originalFetch = globalThis.fetch;

    afterEach(() => {
        globalThis.fetch = originalFetch;
    });

    it("preserves non-JSON error bodies (e.g. HTML 502) without double-reading the stream", async () => {
        globalThis.fetch = vi.fn().mockResolvedValue(
            new Response("<html>502 Bad Gateway</html>", {
                status: 502,
                headers: { "Content-Type": "text/html" },
            })
        );
        const client = new AiWorkerClient(
            new ConfigService({ AI_WORKER_URL: "http://127.0.0.1:8000" })
        );

        await expect(client.listModels()).rejects.toMatchObject({
            status: 502,
            detail: "<html>502 Bad Gateway</html>",
        });
        await expect(client.listModels()).rejects.toBeInstanceOf(WorkerError);
    });
});
