import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * The app's cleaned artist/title for a queued analysis (used when the recording is not
 * recognised). Nullable columns, so the previous backend version keeps working after a rollback.
 */
export class AddJobNameHints1765000000001 implements MigrationInterface {
    name = "AddJobNameHints1765000000001";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            ALTER TABLE "analysis_jobs"
                ADD COLUMN "hint_artist" VARCHAR(300),
                ADD COLUMN "hint_title"  VARCHAR(300)
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            ALTER TABLE "analysis_jobs"
                DROP COLUMN "hint_title",
                DROP COLUMN "hint_artist"
        `);
    }
}
