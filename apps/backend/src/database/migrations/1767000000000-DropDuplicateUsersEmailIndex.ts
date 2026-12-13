import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Removes the duplicate non-unique B-tree index on `users(email)` — `UQ_users_email` already
 * creates the exact same index. Backward-compatible with earlier releases.
 */
export class DropDuplicateUsersEmailIndex1767000000000 implements MigrationInterface {
    name = "DropDuplicateUsersEmailIndex1767000000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX IF EXISTS "IDX_users_email"`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE INDEX IF NOT EXISTS "IDX_users_email" ON "users" ("email")`
        );
    }
}
