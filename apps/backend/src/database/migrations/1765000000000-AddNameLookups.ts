import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Cache of the online artist/title check for messy file names. A new table only, so the previous
 * backend version keeps working after a rollback.
 */
export class AddNameLookups1765000000000 implements MigrationInterface {
    name = "AddNameLookups1765000000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            CREATE TABLE "name_lookups" (
                "id"         UUID         NOT NULL DEFAULT gen_random_uuid(),
                "lookup_key" VARCHAR(700) NOT NULL,
                "artist"     VARCHAR(300),
                "title"      VARCHAR(300),
                "source"     VARCHAR(16),
                "created_at" TIMESTAMPTZ  NOT NULL DEFAULT now(),
                CONSTRAINT "PK_name_lookups" PRIMARY KEY ("id")
            )
        `);
        await queryRunner.query(
            `CREATE UNIQUE INDEX "UQ_name_lookups_key" ON "name_lookups" ("lookup_key")`
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "name_lookups"`);
    }
}
