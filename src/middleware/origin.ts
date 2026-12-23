import type { Config } from "../config/index.js";
export function originAllowed(origin: string | undefined, c: Config) {
  if (origin === undefined) return true;
  if (origin === "null") return c.ALLOW_NULL_ORIGIN;
  return (
    origin === new URL(c.PUBLIC_BASE_URL).origin ||
    c.CORS_ALLOWED_ORIGINS.split(",")
      .map((x) => x.trim())
      .includes(origin)
  );
}
