import { readdirSync } from "fs";
import { join } from "path";
import { MIGRATIONS } from "../src/database/migrations";

describe("MIGRATIONS", () => {
    it("lists every file in src/database/migrations, oldest first", () => {
        // `<timestamp>-<Name>.ts` exports the class `<Name><timestamp>`.
        const fromFiles = readdirSync(join(__dirname, "../src/database/migrations"))
            .filter((file) => file.endsWith(".ts"))
            .sort()
            .map((file) => {
                const match = /^(\d+)-(\w+)\.ts$/.exec(file);
                if (!match) throw new Error(`Unexpected migration file name: ${file}`);
                return `${match[2]}${match[1]}`;
            });
        expect(MIGRATIONS.map((migration) => migration.name)).toEqual(fromFiles);
    });
});
