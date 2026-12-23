import { writeFileSync } from "node:fs";
import { buildApp } from "../src/server/app.js";
import { loadConfig } from "../src/config/index.js";
const { app } = await buildApp(
  loadConfig({
    NODE_ENV: "test",
    DATABASE_PATH: ":memory:",
    ALLOW_DIAGNOSTIC_ENDPOINTS: true,
    LOG_LEVEL: "silent",
  }),
);
try {
  await app.ready();
  const document = { ...app.swagger(), servers: [{ url: "/" }] };
  writeFileSync("docs/openapi.json", JSON.stringify(document, null, 2) + "\n");
  console.log("Exported docs/openapi.json from actual registered routes.");
} finally {
  await app.close();
}
