import { startBackend } from "./support/backend";

/** A deploy stops the container while phones listen: an open stream must not hold the server. */
describe("shutdown with an open event stream", () => {
    it("ends the stream, so the server can close", async () => {
        const backend = await startBackend();
        const user = await backend.newUser();
        const { accessToken } = await backend.signIn(user);
        const stream = await fetch(`${backend.publicApi}/analysis/events`, {
            headers: { Authorization: `Bearer ${accessToken}`, Connection: "close" },
        });
        expect(stream.status).toBe(200);
        const received = stream.text();

        await backend.close();

        expect(await received).toContain("event: ping");
    }, 15_000);
});
