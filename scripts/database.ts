import { loadConfig } from "../src/config/index.js";
import { openDatabase } from "../src/database/index.js";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const c = loadConfig();
const db = openDatabase(c.DATABASE_PATH);

try
{
    switch (process.argv[2])
    {
        case "migrate":
        {
            console.log("Migrations applied:", db.prepare("SELECT * FROM schema_migrations").all());
            break;
        }

        case "check":
        {
            const result = db.pragma("integrity_check");
            console.log(result);
            if (JSON.stringify(result) !== '[{"integrity_check":"ok"}]') process.exitCode = 1;
            break;
        }

        case "backup":
        {
            mkdirSync("./data/backups", { recursive: true });
            const file = resolve(process.argv[3] ?? `./data/backups/motion-brain-${Date.now()}.sqlite`,);
            await db.backup(file);
            console.log("Consistent SQLite online backup:", file);
            break;
        }

        default:
            throw new Error("Use migrate, check, or backup [destination]");
    }
}
finally
{
    db.close();
}