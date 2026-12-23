import { buildApp } from "./app.js";
const { app, config } = await buildApp();
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    void app.close().then(() => process.exit(0));
  });
await app.listen({ host: config.HOST, port: config.PORT });
if (!config.ADMIN_PASSWORD_HASH)
  app.log.warn(
    "Admin login disabled. Run npm run setup to create a secure local .env.",
  );
