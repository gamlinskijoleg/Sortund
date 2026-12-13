import { DataSource } from "typeorm";
import * as dotenv from "dotenv";
import { join } from "path";
import { MIGRATIONS } from "./migrations";

// Load .env from the backend app root (apps/backend/.env)
dotenv.config({ path: join(__dirname, "../../.env") });

export default new DataSource({
    type: "postgres",
    // Read by the TypeORM CLI (migrations by hand), not by a Turborepo task.
    // eslint-disable-next-line turbo/no-undeclared-env-vars
    url: process.env.DATABASE_URL,
    entities: [join(__dirname, "../**/*.entity{.ts,.js}")],
    migrations: MIGRATIONS,
    logging: true,
});
