// Operator tools also work when a TS runtime cannot query the OS account API.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const tool = process.argv[2];
if (!["setup", "database", "load", "export-openapi"].includes(tool))
  throw new Error("Unknown operator tool");
const compiled = path.resolve("dist/tools/scripts", tool + ".js");
if (!fs.existsSync(compiled)) {
  const result = spawnSync(
    process.execPath,
    [require.resolve("typescript/bin/tsc"), "-p", "tsconfig.tools.json"],
    { stdio: "inherit" },
  );
  if (result.status !== 0) process.exit(result.status || 1);
}
const result = spawnSync(
  process.execPath,
  ["--env-file-if-exists=.env", compiled, ...process.argv.slice(3)],
  { stdio: "inherit" },
);
if (result.error) throw result.error;
process.exitCode = result.status || 0;
