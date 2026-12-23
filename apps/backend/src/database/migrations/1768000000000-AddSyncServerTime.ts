import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * When a synced change reached the server. Incremental downloads (`since`) select by it instead of
 * by the device's edit time, which misses edits uploaded late (made offline). The default keeps the
 * previous backend version working (deploy rollback): its writes simply get the current time.
 */
export class AddSyncServerTime1768000000000 implements MigrationInterface {
    name = "AddSyncServerTime1768000000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        for (const table of ["library_items", "synced_playlists"]) {
            await queryRunner.query(`
                ALTER TABLE "${table}" ADD COLUMN "server_updated_at" BIGINT NOT NULL
                    DEFAULT (floor(extract(epoch FROM clock_timestamp()) * 1000))::bigint
            `);
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        for (const table of ["library_items", "synced_playlists"]) {
            await queryRunner.query(`ALTER TABLE "${table}" DROP COLUMN "server_updated_at"`);
        }
    }
}
