/* Dependency-free syntax verification using an explicitly supplied TypeScript installation.
   This is supplementary and never substitutes for npm run typecheck or tests. */
const fs = require("node:fs");
const path = require("node:path");
const ts = require(process.argv[2] || "typescript");
let errors = 0,
  count = 0;
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(file);
    else if (file.endsWith(".ts")) {
      const result = ts.transpileModule(fs.readFileSync(file, "utf8"), {
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
          strict: true,
        },
        fileName: file,
        reportDiagnostics: true,
      });
      for (const diagnostic of result.diagnostics || []) {
        if (diagnostic.category === ts.DiagnosticCategory.Error) {
          errors++;
          console.error(
            file +
              ": " +
              ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
          );
        }
      }
      count++;
    }
  }
}
for (const dir of ["src", "scripts", "tests"]) walk(dir);
console.log(
  `${count} TypeScript files syntax-checked; ${errors} syntax errors. Dependencies were not resolved; this is not full type checking.`,
);
process.exitCode = errors ? 1 : 0;
