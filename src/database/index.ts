import Database from "better-sqlite3";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { profiles } from "../controllers/profiles.js";
export function openDatabase(path: string) {
  if (path !== ":memory:")
    mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  const sql = readFileSync(
    resolve("src/database/migrations/001-initial.sql"),
    "utf8",
  );
  db.transaction(() => db.exec(sql))();
  const insert = db.prepare(
    "INSERT OR IGNORE INTO controller_profiles VALUES (?,?)",
  );
  for (const p of profiles) insert.run(p.id, JSON.stringify(p));
  return db;
}
export type DB = ReturnType<typeof openDatabase>;
