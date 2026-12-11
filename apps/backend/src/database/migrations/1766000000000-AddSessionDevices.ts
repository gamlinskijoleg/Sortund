import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Device list in the app: which phone a session belongs to and when it was last used.
 * All columns are nullable, so the previous backend version keeps working (deploy rollback),
 * and sessions created before this migration simply show an unknown device.
 */
export class AddSessionDevices1766000000000 implements MigrationInterface {
    name = "AddSessionDevices1766000000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            ALTER TABLE "sessions"
                ADD COLUMN "device_model" VARCHAR(100),
                ADD COLUMN "device_os"    VARCHAR(60),
                ADD COLUMN "device_type"  VARCHAR(20),
                ADD COLUMN "last_used_at" TIMESTAMPTZ
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            ALTER TABLE "sessions"
                DROP COLUMN "last_used_at",
                DROP COLUMN "device_type",
                DROP COLUMN "device_os",
                DROP COLUMN "device_model"
        `);
    }
}
