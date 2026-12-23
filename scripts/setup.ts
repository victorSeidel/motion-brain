import { existsSync, writeFileSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { passwordHash } from "../src/security/index.js";
if (existsSync(".env"))
  throw new Error(
    ".env already exists. Keep existing secrets; rotate deliberately.",
  );
const password = randomBytes(24).toString("base64url");
const template = readFileSync(".env.example", "utf8")
  .replace(
    "ADMIN_PASSWORD_HASH=",
    "ADMIN_PASSWORD_HASH=" + passwordHash(password),
  )
  .replace("TOKEN_SECRET=", "TOKEN_SECRET=" + randomBytes(32).toString("hex"));
writeFileSync(".env", template, { mode: 0o600 });
console.log(
  "Created .env. Administrator password (save securely):\n" +
    password +
    "\nProduction: set NODE_ENV, PUBLIC_BASE_URL and CORS policy before starting.",
);
