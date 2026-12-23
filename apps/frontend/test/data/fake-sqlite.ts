/**
 * The subset of the expo-sqlite API used by src/data/db.ts, backed by Node's built-in SQLite, so the
 * real SQL (migrations, upserts, batched statements) runs in tests. Use it with
 * `jest.mock("expo-sqlite", () => jest.requireActual<object>("./fake-sqlite"))`.
 */

type Params = unknown[] | [Record<string, unknown>];
type NodeStatement = {
    run: (...params: unknown[]) => { changes: number | bigint; lastInsertRowid: number | bigint };
    get: (...params: unknown[]) => unknown;
    all: (...params: unknown[]) => unknown[];
};
type NodeDatabase = {
    exec: (sql: string) => void;
    prepare: (sql: string) => NodeStatement;
    /** True while a transaction is open (BEGIN without COMMIT / ROLLBACK yet). */
    readonly isTransaction: boolean;
};

const { DatabaseSync } = jest.requireActual<{ DatabaseSync: new (path: string) => NodeDatabase }>(
    "node:sqlite"
);

/** Every statement passed to the database, for tests that count round trips. */
export const statements: string[] = [];

let current: NodeDatabase | null = null;

/** The database opened by the module under test (for seeding and assertions). */
export function rawDb(): NodeDatabase {
    if (!current) throw new Error("openDatabaseSync has not been called");
    return current;
}

function prepare(db: NodeDatabase, sql: string) {
    statements.push(sql.trim());
    return db.prepare(sql);
}

function run(db: NodeDatabase, sql: string, params: Params) {
    const result = prepare(db, sql).run(...params);
    return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
}

export function openDatabaseSync(_name: string) {
    const db = new DatabaseSync(":memory:");
    current = db;
    const transaction = <T>(fn: () => T): T => {
        db.exec("BEGIN");
        try {
            const result = fn();
            db.exec("COMMIT");
            return result;
        } catch (error) {
            db.exec("ROLLBACK");
            throw error;
        }
    };
    return {
        execSync: (sql: string) => {
            statements.push(sql.trim());
            db.exec(sql);
        },
        getFirstSync: (sql: string, ...params: Params) => prepare(db, sql).get(...params) ?? null,
        getAllSync: (sql: string, ...params: Params) => prepare(db, sql).all(...params),
        runSync: (sql: string, ...params: Params) => run(db, sql, params),
        runAsync: (sql: string, ...params: Params) => Promise.resolve(run(db, sql, params)),
        withTransactionSync: (fn: () => void) => transaction(fn),
        isInTransactionSync: () => db.isTransaction,
        withTransactionAsync: async (fn: () => Promise<void>) => {
            db.exec("BEGIN");
            try {
                await fn();
                db.exec("COMMIT");
            } catch (error) {
                db.exec("ROLLBACK");
                throw error;
            }
        },
        prepareSync: (sql: string) => {
            const statement = prepare(db, sql);
            return {
                executeSync: (...params: Params) => {
                    statements.push(sql.trim());
                    return statement.run(...params);
                },
                finalizeSync: () => undefined,
            };
        },
        prepareAsync: (sql: string) => {
            const statement = prepare(db, sql);
            return Promise.resolve({
                executeAsync: (...params: Params) => {
                    statements.push(sql.trim());
                    return Promise.resolve(statement.run(...params));
                },
                finalizeAsync: () => Promise.resolve(),
            });
        },
    };
}
