/* Supplemental execution against real Node SQLite, not a replacement for the
   better-sqlite3/Vitest integration suite. Requires Node 22 with node:sqlite. */
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const { DatabaseSync } = require("node:sqlite");
const ts = require(process.argv[2] || "typescript");
async function main() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  const migration = fs.readFileSync(
    "src/database/migrations/001-initial.sql",
    "utf8",
  );
  db.exec(migration);
  db.exec(migration);
  assert.equal(
    db.prepare("SELECT count(*) n FROM schema_migrations").get().n,
    1,
  );
  let queries = 0;
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (file.endsWith(".ts")) {
        const source = ts.createSourceFile(
          file,
          fs.readFileSync(file, "utf8"),
          ts.ScriptTarget.Latest,
          true,
        );
        function visit(node) {
          if (
            ts.isCallExpression(node) &&
            ts.isPropertyAccessExpression(node.expression) &&
            node.expression.name.text === "prepare" &&
            node.arguments.length === 1 &&
            ts.isStringLiteral(node.arguments[0])
          ) {
            const sql = node.arguments[0].text;
            db.prepare(sql);
            queries++;
            const next = node.parent;
            if (
              ts.isPropertyAccessExpression(next) &&
              ["run", "get", "all"].includes(next.name.text) &&
              ts.isCallExpression(next.parent)
            ) {
              const arity = (sql.match(/\?/g) || []).length;
              assert.equal(
                next.parent.arguments.length,
                arity,
                `${file}: bound argument count for ${sql}`,
              );
            }
          }
          ts.forEachChild(node, visit);
        }
        visit(source);
      }
    }
  }
  walk("src");
  console.log(
    `PASS migration idempotence and ${queries} real SQLite prepared statements/binding arities`,
  );
  const sources = {
    sessions: "src/sessions/index.ts",
    security: "src/security/index.ts",
    cache: "src/cache/index.ts",
    errors: "src/utils/errors.ts",
  };
  const dir = path.resolve(".verification");
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, file] of Object.entries(sources)) {
    let js = ts.transpileModule(fs.readFileSync(file, "utf8"), {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
      },
    }).outputText;
    js = js
      .replaceAll("../security/index.js", "./security.mjs")
      .replaceAll("../cache/index.js", "./cache.mjs")
      .replaceAll("../utils/errors.js", "./errors.mjs");
    fs.writeFileSync(path.join(dir, name + ".mjs"), js);
  }
  const { Sessions } = await import(
    pathToFileURL(path.join(dir, "sessions.mjs"))
  );
  // Both drivers expose prepared statement run/get/all. This adapter adds only
  // better-sqlite3's transaction callback around the actual Node SQLite engine.
  const repository = {
    prepare: (sql) => db.prepare(sql),
    transaction:
      (fn) =>
      (...args) => {
        db.exec("BEGIN");
        try {
          const value = fn(...args);
          db.exec("COMMIT");
          return value;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
  };
  const config = {
    TOKEN_SECRET: "supplementary-test-secret",
    PUBLIC_BASE_URL: "http://localhost:3000",
    SESSION_TTL_SECONDS: 3600,
    SESSION_IDLE_TIMEOUT_SECONDS: 900,
    RECONNECT_GRACE_SECONDS: 120,
    MAX_ACTIVE_SESSIONS: 1000,
    MAX_CONTROLLERS_PER_SESSION: 4,
    DATA_RETENTION_DAYS: 7,
  };
  const service = new Sessions(repository, config);
  const input = {
    gameId: "actual-sql-test",
    gameName: "SQLite session check",
    protocolVersion: "1.0",
    maxControllers: 1,
    controllerType: "motion-paddle",
    metadata: { platform: "automated" },
  };
  const s = service.create(input),
    other = service.create(input);
  assert.notEqual(s.sessionId, other.sessionId);
  assert.notEqual(s.pairingCode, other.pairingCode);
  assert.notEqual(s.hostToken, other.hostToken);
  assert.equal(service.host(s.sessionId, s.hostToken).id, s.sessionId);
  assert.throws(() => service.host(s.sessionId, other.hostToken));
  assert.ok(
    !JSON.stringify(service.public(service.get(s.sessionId))).includes(
      s.hostToken,
    ),
  );
  const c = service.pair({
    pairingCode: s.pairingCode,
    deviceName: "Test controller",
    controllerType: "motion-paddle",
    protocolVersion: "1.0",
  });
  assert.equal(
    service.controller(c.controllerId, c.controllerToken).session_id,
    s.sessionId,
  );
  assert.throws(() => service.controller(c.controllerId, s.hostToken));
  assert.throws(() =>
    service.pair({
      pairingCode: s.pairingCode,
      deviceName: "Over quota",
      controllerType: "motion-paddle",
      protocolVersion: "1.0",
    }),
  );
  service.connection(s.sessionId, undefined, true);
  service.connection(s.sessionId, c.controllerId, true);
  assert.equal(service.get(s.sessionId).status, "connected");
  service.connection(s.sessionId, c.controllerId, false);
  assert.equal(service.get(s.sessionId).status, "waiting_for_controller");
  assert.equal(
    service.controller(c.controllerId, c.controllerToken).id,
    c.controllerId,
  );
  service.connection(s.sessionId, c.controllerId, true);
  service.state(s.sessionId, "paused");
  assert.equal(service.get(s.sessionId).status, "paused");
  service.state(s.sessionId, "active");
  service.cleanup();
  const regenerated = service.regenerate(service.get(s.sessionId));
  assert.notEqual(regenerated.pairingCode, s.pairingCode);
  service.revoke(c.controllerId);
  assert.throws(() => service.controller(c.controllerId, c.controllerToken));
  const c2 = service.pair({
    pairingCode: regenerated.pairingCode,
    deviceName: "Replacement",
    controllerType: "motion-paddle",
    protocolVersion: "1.0",
  });
  assert.ok(c2.controllerToken);
  service.close(s.sessionId);
  assert.throws(() => service.host(s.sessionId, s.hostToken));
  assert.throws(() => service.controller(c2.controllerId, c2.controllerToken));
  db.prepare("UPDATE sessions SET expires_at=? WHERE id=?").run(
    Date.now() - 100,
    other.sessionId,
  );
  service.active.delete(other.sessionId);
  assert.throws(() => service.get(other.sessionId));
  assert.equal(service.get(other.sessionId, true).status, "expired");
  const integrity = db.prepare("PRAGMA integrity_check").get();
  assert.equal(integrity.integrity_check, "ok");
  console.log(
    "PASS actual session creation, distinct credentials, host auth, controller auth, isolation, capacity, state transitions, reconnect eligibility, code regeneration, revocation, closure, expiration and integrity using real SQLite.",
  );
  db.close();
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
