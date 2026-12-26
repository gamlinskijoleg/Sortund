import { randomUUID } from "crypto";
import { BadGatewayException } from "@nestjs/common";
import { DataSource } from "typeorm";
import { WorkerError } from "../src/ai-worker/ai-worker.client";
import { TrackAnalysis } from "../src/analysis/entities/track-analysis.entity";
import { CorrectionsService } from "../src/corrections/corrections.service";
import {
    Correction,
    CorrectionField,
    CorrectionStatus,
} from "../src/corrections/entities/correction.entity";
import { ModelVersion, type ModelMetrics } from "../src/models/entities/model-version.entity";
import { ModelsService } from "../src/models/models.service";
import { startBackend, type Backend } from "./support/backend";

/** From users' genre fixes to a new model version: what is learned from and what is recorded. */
describe("retraining on users' fixes (PostgreSQL)", () => {
    let backend: Backend;
    let models: ModelsService;
    let dataSource: DataSource;
    let userId: string;

    const metrics: ModelMetrics = {
        accuracy: 0.7,
        macro_f1: 0.6,
        f1_per_genre: {},
        confusion_matrix: [],
        labels: ["metal", "pop", "rock"],
        feature_size: 2,
    };

    beforeAll(async () => {
        backend = await startBackend();
        models = backend.app.get(ModelsService);
        dataSource = backend.app.get(DataSource);
    });
    afterAll(() => backend.close());

    beforeEach(async () => {
        await dataSource.getRepository(Correction).clear();
        await dataSource.getRepository(ModelVersion).clear();
        const active = await saveVersion("v9");
        await models.activate(active.id);
        userId = (await backend.newUser()).id;
        backend.worker.train.mockImplementation((version: string) =>
            Promise.resolve({
                version,
                metrics,
                weights_b64: Buffer.from("weights").toString("base64"),
            })
        );
    });

    const saveVersion = (version: string) =>
        dataSource.getRepository(ModelVersion).save({ version, metrics, isActive: false });

    /** An analysed track whose genre a user has fixed. */
    async function fix(options: Partial<Correction> & { features?: number[] | null } = {}) {
        const { features = [0.1, 0.2], ...correction } = options;
        const fingerprint = correction.fingerprint ?? randomUUID();
        if (!correction.fingerprint) {
            await dataSource
                .getRepository(TrackAnalysis)
                .save({ fingerprint, modelVersion: "v9", result: {}, features });
        }
        return dataSource.getRepository(Correction).save({
            userId,
            fingerprint,
            field: CorrectionField.Genre,
            oldValue: "rock",
            newValue: "metal",
            status: CorrectionStatus.Approved,
            ...correction,
        });
    }
    const usedIn = async (correction: Correction) =>
        (await dataSource.getRepository(Correction).findOneByOrFail({ id: correction.id }))
            .usedInVersion;
    const samples = (): unknown => backend.worker.train.mock.lastCall?.[1];

    it("learns only from approved genre fixes and records where they went", async () => {
        const approved = await fix({ newValue: "Metal" });
        const pending = await fix({ status: CorrectionStatus.Pending });
        const rejected = await fix({ status: CorrectionStatus.Rejected });
        const mood = await fix({ field: CorrectionField.Mood, newValue: "calm" });

        const trained = await models.train();

        expect(samples()).toEqual([{ features: [0.1, 0.2], label: "metal" }]);
        expect(trained.version).toBe("v10");
        expect(await usedIn(approved)).toBe("v10");
        for (const other of [pending, rejected, mood]) expect(await usedIn(other)).toBeNull();
    });

    it("takes the user's latest fix of a track, but one from every user", async () => {
        const first = await fix({ newValue: "pop" });
        await fix({ fingerprint: first.fingerprint, newValue: "metal" });
        const other = await backend.newUser();
        await fix({ fingerprint: first.fingerprint, userId: other.id, newValue: "rock" });

        await models.train();

        expect(samples()).toEqual([
            { features: [0.1, 0.2], label: "metal" },
            { features: [0.1, 0.2], label: "rock" },
        ]);
    });

    it("leaves out tracks the current model cannot learn from, in training and in the admin list", async () => {
        const usable = await fix();
        const otherFeatures = await fix({ features: [0.1, 0.2, 0.3] }); // analysed by an older model
        const noFeatures = await fix({ features: null });
        const unknownGenre = await fix({ newValue: "polka" });

        const list = await backend.app.get(CorrectionsService).list({ page: 1, pageSize: 10 });
        await models.train();

        const usableIds = list.items.filter((c) => c.usableForTraining).map((c) => c.id);
        expect(usableIds).toEqual([usable.id]);
        expect(await usedIn(usable)).toBe("v10");
        for (const skipped of [otherFeatures, noFeatures, unknownGenre]) {
            expect(await usedIn(skipped)).toBeNull();
        }
    });

    it("does not activate the new version by itself", async () => {
        await models.train();

        expect(await models.getActiveVersion()).toBe("v9");
    });

    it("stores nothing when the worker fails, so the same version can be trained again", async () => {
        const correction = await fix();
        backend.worker.train.mockRejectedValueOnce(new WorkerError("out of memory", 500));

        await expect(models.train()).rejects.toThrow(BadGatewayException);

        expect(await usedIn(correction)).toBeNull();
        expect((await models.train()).version).toBe("v10");
    });
});
