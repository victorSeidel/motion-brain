import "dotenv/config";
import { z } from "zod";
import { randomBytes } from "node:crypto";
const flag = z
  .union([
    z.boolean(),
    z.enum(["true", "false"]).transform((v) => v === "true"),
  ])
  .default(false);
const integer = (n: number, min = 1, max = 2147483647) =>
  z.coerce.number().int().min(min).max(max).default(n);
export const configSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  HOST: z.string().default("0.0.0.0"),
  PORT: integer(3000, 0, 65535),
  PUBLIC_BASE_URL: z.string().url().default("http://localhost:3000"),
  DATABASE_PATH: z.string().default("./data/motion-brain.sqlite"),
  CACHE_DRIVER: z.enum(["memory", "redis"]).default("memory"),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  CORS_ALLOWED_ORIGINS: z.string().default("http://localhost:3000"),
  ALLOW_NULL_ORIGIN: flag,
  ALLOW_DIAGNOSTIC_ENDPOINTS: flag,
  ADMIN_PASSWORD_HASH: z.string().default(""),
  TOKEN_SECRET: z.string().default(""),
  SESSION_TTL_SECONDS: integer(7200),
  SESSION_IDLE_TIMEOUT_SECONDS: integer(900),
  RECONNECT_GRACE_SECONDS: integer(120),
  MAX_ACTIVE_SESSIONS: integer(1000),
  MAX_CONTROLLERS_PER_SESSION: integer(4, 1, 4),
  MAX_MOTION_HZ: integer(90, 1, 240),
  DEFAULT_MOTION_HZ: integer(30, 1, 60),
  MAX_WS_PAYLOAD_BYTES: integer(8192, 1024, 65536),
  WS_AUTH_TIMEOUT_MS: integer(5000),
  WS_HEARTBEAT_INTERVAL_MS: integer(15000),
  LOG_LEVEL: z
    .enum(["silent", "fatal", "error", "warn", "info", "debug", "trace"])
    .default("info"),
  DATA_RETENTION_DAYS: integer(7),
  TRUST_PROXY: flag,
  STORAGE_PERSISTENT: flag,
  MAX_CONNECTIONS: integer(5000),
});
export type Config = z.infer<typeof configSchema>;
export function loadConfig(
  input: Record<string, unknown> = process.env,
): Config {
  const c = configSchema.parse(input);
  if (
    c.NODE_ENV === "production" &&
    (c.TOKEN_SECRET.length < 32 ||
      !/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/.test(c.ADMIN_PASSWORD_HASH) ||
      !c.PUBLIC_BASE_URL.startsWith("https://"))
  )
    throw new Error(
      "Production requires HTTPS PUBLIC_BASE_URL, TOKEN_SECRET (32+ chars), and setup-generated ADMIN_PASSWORD_HASH",
    );
  if (!c.TOKEN_SECRET) c.TOKEN_SECRET = randomBytes(32).toString("hex");
  return c;
}
