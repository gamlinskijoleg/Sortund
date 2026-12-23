import { randomUUID } from "crypto";
import { DataSource } from "typeorm";
import { CorrectionsService } from "../src/corrections/corrections.service";
import { Correction, CorrectionField } from "../src/corrections/entities/correction.entity";
import { startBackend, type Backend } from "./support/backend";

/** Users' genre / mood fixes: one pending fix per track and field, kept against the analysis value. */
describe("corrections (PostgreSQL)", () => {
    let backend: Backend;
    let corrections: CorrectionsService;
    let dataSource: DataSource;

    beforeAll(async () => {
        backend = await startBackend();
        corrections = backend.app.get(CorrectionsService);
        dataSource = backend.app.get(DataSource);
    });
    afterAll(() => backend.close());

    const pending = (userId: string, fingerprint: string) =>
        dataSource.getRepository(Correction).findBy({ userId, fingerprint });

    const fix = (userId: string, fingerprint: string, oldValue: string, newValue: string) =>
        corrections.create(userId, {
            fingerprint,
            field: CorrectionField.Genre,
            oldValue,
            newValue,
        });

    it("keeps the analysis value as the old value when the fix is changed again", async () => {
        const user = await backend.newUser();
        const fingerprint = randomUUID();

        await fix(user.id, fingerprint, "rock", "metal");
        await fix(user.id, fingerprint, "metal", "blues");

        expect(await pending(user.id, fingerprint)).toEqual([
            expect.objectContaining({ oldValue: "rock", newValue: "blues" }),
        ]);
    });

    it("withdraws the pending fix when the value is changed back to the analysis one", async () => {
        const user = await backend.newUser();
        const fingerprint = randomUUID();
        await fix(user.id, fingerprint, "rock", "metal");

        const result = await fix(user.id, fingerprint, "metal", "Rock");

        expect(result.status).toBe("withdrawn");
        expect(await pending(user.id, fingerprint)).toEqual([]);
    });

    it("does not touch another user's pending fix of the same track", async () => {
        const [first, second] = [await backend.newUser(), await backend.newUser()];
        const fingerprint = randomUUID();
        await fix(first.id, fingerprint, "rock", "metal");

        await fix(second.id, fingerprint, "rock", "pop");

        expect(await pending(first.id, fingerprint)).toEqual([
            expect.objectContaining({ oldValue: "rock", newValue: "metal" }),
        ]);
    });
});
