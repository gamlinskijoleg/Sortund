import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Says what the two existing genre-model versions were tested on, so the admin panel does not put
 * their accuracies side by side as if they were comparable. Newer versions get the same `dataset`
 * from training (apps/ai-worker/app/ml/genre_model.py, dataset_summary).
 *
 * v1 was tested on a random 80/20 split of GTZAN, where an artist can be in both parts; on the
 * fault-filtered GTZAN split (Kereliuk, Sturm, Larsen 2015) it scored 0.772. v2 is tested on that
 * filtered split plus the owner's labelled library, with no artist in both parts.
 */
const DATASETS: Record<string, object> = {
    v1: {
        split: "random",
        sources: ["gtzan"],
        reference: { gtzan_fault_filtered: { accuracy: 0.772 } },
    },
    v2: {
        split: "fixed",
        sources: ["gtzan", "library"],
        test_parts: {
            gtzan: { accuracy: 0.7931, test_samples: 261 },
            library: { accuracy: 0.4434, test_samples: 106 },
        },
    },
};

export class DescribeModelDatasets1769000000000 implements MigrationInterface {
    name = "DescribeModelDatasets1769000000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        for (const [version, dataset] of Object.entries(DATASETS)) {
            await queryRunner.query(
                `UPDATE "model_versions"
                    SET "metrics" = "metrics" || jsonb_build_object('dataset', $2::jsonb)
                  WHERE "version" = $1 AND "metrics" IS NOT NULL AND NOT "metrics" ? 'dataset'`,
                [version, JSON.stringify(dataset)]
            );
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `UPDATE "model_versions" SET "metrics" = "metrics" - 'dataset' WHERE "version" = ANY($1)`,
            [Object.keys(DATASETS)]
        );
    }
}
