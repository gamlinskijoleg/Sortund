import { ConflictException } from "@nestjs/common";
import { DataSource } from "typeorm";
import { ModelVersion, type ModelMetrics } from "../src/models/entities/model-version.entity";
import { WorkerError } from "../src/ai-worker/ai-worker.client";
import { ModelsService } from "../src/models/models.service";
import { startBackend, type Backend } from "./support/backend";

/** Genre model versions: activation only without regressions (REQ 75), restore on the worker. */
describe("genre models (PostgreSQL)", () => {
    let backend: Backend;
    let models: ModelsService;
    let dataSource: DataSource;

    beforeAll(async () => {
        backend = await startBackend();
        models = backend.app.get(ModelsService);
        dataSource = backend.app.get(DataSource);
        await dataSource.getRepository(ModelVersion).clear();
    });
    afterAll(() => backend.close());

    const metrics = (accuracy: number, macroF1: number): ModelMetrics => ({
        accuracy,
        macro_f1: macroF1,
        f1_per_genre: {},
        confusion_matrix: [],
        labels: ["rock"],
    });
    let versionNumber = 100;
    const save = (m: ModelMetrics | null, weights: Buffer | null = Buffer.from("weights")) =>
        dataSource.getRepository(ModelVersion).save({
            version: `v${versionNumber++}`,
            metrics: m,
            weights,
            isActive: false,
        });

    it("activates the first version and serves it as the active one", async () => {
        const first = await save(metrics(0.7, 0.6));

        await models.activate(first.id);

        expect(await models.getActiveVersion()).toBe(first.version);
    });

    it("refuses a version that is worse in accuracy or macro-F1", async () => {
        const active = await save(metrics(0.8, 0.7));
        await models.activate(active.id);

        for (const worse of [metrics(0.79, 0.9), metrics(0.9, 0.69), null]) {
            const candidate = await save(worse);
            await expect(models.activate(candidate.id)).rejects.toThrow(ConflictException);
        }
        expect(await models.getActiveVersion()).toBe(active.version);
    });

    it("activates an equal or better version and deactivates the old one", async () => {
        const old = await save(metrics(0.85, 0.75));
        await models.activate(old.id);
        const better = await save(metrics(0.85, 0.8));

        await models.activate(better.id);

        expect(await models.getActiveVersion()).toBe(better.version);
        const active = await dataSource.getRepository(ModelVersion).findBy({ isActive: true });
        expect(active.map((v) => v.version)).toEqual([better.version]);
    });

    it("uploads stored weights to a worker that lost the version", async () => {
        const stored = await save(metrics(0.5, 0.5));
        const lost = await save(metrics(0.5, 0.5), null);

        expect(await models.restoreOnWorker(stored.version)).toBe(true);
        expect(backend.worker.uploadModel).toHaveBeenCalledWith(
            stored.version,
            Buffer.from("weights"),
            stored.metrics
        );
        expect(await models.restoreOnWorker(lost.version)).toBe(false);
    });

    it("replaces an active version the worker cannot run with one it can", async () => {
        const legacy = await save(metrics(0.9, 0.9)); // trained on other features
        await models.activate(legacy.id);
        const runnable = { ...metrics(0.6, 0.5), feature_size: 1280 };
        backend.worker.listModels.mockResolvedValueOnce([{ version: "v2", metrics: runnable }]);
        backend.worker.exportModel.mockResolvedValueOnce({
            version: "v2",
            metrics: runnable,
            weights_b64: Buffer.from("w").toString("base64"),
        });

        await models.seedFromWorker();

        expect(await models.getActiveVersion()).toBe("v2");
        const stored = await dataSource
            .getRepository(ModelVersion)
            .findOneByOrFail({ id: legacy.id });
        expect(stored.isActive).toBe(false);
    });

    it("refuses to restore weights the worker cannot run", async () => {
        const stored = await save(metrics(0.5, 0.5));
        backend.worker.uploadModel.mockRejectedValueOnce(new WorkerError("features", 400));

        expect(await models.restoreOnWorker(stored.version)).toBe(false);
    });
});
