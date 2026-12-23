/* Supplemental real runtime assertions for dependency-free core modules.
   Usage: node scripts/core-check.cjs /absolute/path/to/typescript.js */
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const ts = require(process.argv[2] || "typescript");
async function run() {
  const dir = path.resolve(".verification");
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, source] of Object.entries({
    math: "src/motion/math.ts",
    cache: "src/cache/index.ts",
    security: "src/security/index.ts",
    clock: "src/services/clock.ts",
  })) {
    const result = ts.transpileModule(fs.readFileSync(source, "utf8"), {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
      },
    });
    fs.writeFileSync(path.join(dir, name + ".mjs"), result.outputText);
  }
  const math = await import(pathToFileURL(path.join(dir, "math.mjs"))),
    { MemoryCache } = await import(pathToFileURL(path.join(dir, "cache.mjs"))),
    security = await import(pathToFileURL(path.join(dir, "security.mjs"))),
    { ClockOffsetEstimator } = await import(
      pathToFileURL(path.join(dir, "clock.mjs"))
    );
  let checks = 0;
  function check(name, fn) {
    fn();
    checks++;
    console.log("PASS " + name);
  }
  check("quaternion neutral inverse", () => {
    const q = math.euler(12, 87, -30),
      r = math.multiply(math.inverse(q), q);
    assert.ok(Math.abs(r.w - 1) < 1e-10);
    assert.ok(Math.abs(r.x) < 1e-10);
  });
  check("pitch/yaw/roll normalized", () => {
    const q = math.pitchYawRoll(18, -32, 8);
    assert.ok(Math.abs(Math.hypot(q.x, q.y, q.z, q.w) - 1) < 1e-10);
  });
  check("screen correction normalized", () => {
    const q = math.screenCorrect(math.euler(4, 55, 12), 90);
    assert.ok(Math.abs(Math.hypot(q.x, q.y, q.z, q.w) - 1) < 1e-10);
  });
  check("slerp endpoints", () => {
    const q = math.euler(10, 20, 30);
    assert.deepEqual(math.slerp(math.identity, q, 0), math.identity);
    const r = math.slerp(math.identity, q, 1);
    assert.ok(Math.abs(q.w - r.w) < 1e-10);
  });
  check("LRU eviction", () => {
    const c = new MemoryCache(2, 10000);
    c.set("a", 1);
    c.set("b", 2);
    c.get("a");
    c.set("c", 3);
    assert.equal(c.get("b"), undefined);
    assert.equal(c.get("a"), 1);
  });
  check("latest state replaces previous state", () => {
    const c = new MemoryCache(2);
    c.set("phone", { seq: 1 });
    c.set("phone", { seq: 2 });
    assert.equal(c.size, 1);
    assert.equal(c.get("phone").seq, 2);
  });
  check("cache TTL expires", () => {
    const c = new MemoryCache(2, 0);
    c.set("a", 1);
    assert.equal(c.get("a"), undefined);
  });
  check("unambiguous pairing codes", () => {
    for (let i = 0; i < 10000; i++)
      assert.match(security.pairingCode(), /^[A-HJ-NP-Z2-9]{6}$/);
  });
  check("independent random credentials", () => {
    assert.notEqual(security.secret(), security.secret());
  });
  check("keyed hashes and token comparison", () => {
    const token = security.secret();
    assert.equal(
      security.equal(security.hash(token, "key"), security.hash(token, "key")),
      true,
    );
    assert.equal(
      security.equal(
        security.hash(token, "key"),
        security.hash(token, "other"),
      ),
      false,
    );
  });
  check("administrator scrypt", () => {
    const h = security.passwordHash("test-credential");
    assert.equal(security.passwordValid("test-credential", h), true);
    assert.equal(security.passwordValid("incorrect", h), false);
  });
  check("clock estimate requires repeated samples", () => {
    const c = new ClockOffsetEstimator();
    assert.equal(c.estimate(), null);
    for (let i = 0; i < 4; i++) c.add(1000, 1020, 1110, 20);
    assert.equal(c.estimate().offsetMs, 100);
    assert.equal(c.estimate().uncertaintyMs, 11);
  });
  console.log(
    `${checks} supplemental core checks passed. Full Vitest and integration tests were not run.`,
  );
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
