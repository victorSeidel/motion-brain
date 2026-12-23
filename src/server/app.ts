import Fastify from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import swagger from "@fastify/swagger";
import swaggerUI from "@fastify/swagger-ui";
import staticFiles from "@fastify/static";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { ZodError } from "zod";
import { loadConfig, type Config } from "../config/index.js";
import { openDatabase } from "../database/index.js";
import { Sessions } from "../sessions/index.js";
import { Metrics } from "../metrics/index.js";
import { Gateway } from "../websocket/index.js";
import { registerRoutes } from "../routes/index.js";
import { AppError } from "../utils/errors.js";
import { originAllowed } from "../middleware/origin.js";
import { RedisAdapter } from "../cache/redis.js";
import { randomUUID } from "node:crypto";
import { logRedactionPaths } from "../logging/index.js";
import { describeRoutes } from "../routes/openapi.js";
export async function buildApp(config: Config = loadConfig()) {
  const app = Fastify({
    logger: { level: config.LOG_LEVEL, redact: logRedactionPaths },
    bodyLimit: 16384,
    trustProxy: config.TRUST_PROXY,
    genReqId: () => randomUUID(),
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
  });
  const db = openDatabase(config.DATABASE_PATH),
    sessions = new Sessions(db, config),
    metrics = new Metrics();
  db.transaction(() => {
    db.prepare(
      "UPDATE sessions SET host_connected=0,status=CASE WHEN status IN ('closed','expired','paused') THEN status ELSE 'disconnected' END",
    ).run();
    db.prepare("UPDATE controllers SET last_seen=? WHERE connected=1").run(
      Date.now(),
    );
    db.prepare("UPDATE controllers SET connected=0").run();
  })();
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'", "ws:", "wss:"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    permissionsPolicy: undefined,
  } as any);
  app.addHook("onSend", async (req, reply, payload) => {
    reply.header("x-request-id", req.id);
    reply.header(
      "permissions-policy",
      "accelerometer=(self), gyroscope=(self), magnetometer=(self), camera=(), microphone=(), geolocation=()",
    );
    if (req.url.startsWith("/api/") || req.url === "/metrics")
      reply.header("cache-control", "no-store");
    return payload;
  });
  await app.register(cors, {
    origin: (origin, cb) => cb(null, originAllowed(origin, config)),
    credentials: false,
    methods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-Request-ID",
      "X-Signal-Bench",
    ],
    exposedHeaders: ["X-Request-ID"],
    maxAge: 600,
  });
  await app.register(rateLimit, {
    max: 180,
    timeWindow: "1 minute",
    cache: 10000,
    onExceeded: () => metrics.inc("rate_limit_violations_total"),
    errorResponseBuilder: (_req, context) =>
      new AppError(
        "RATE_LIMIT",
        `Rate limit exceeded; retry in ${context.after}.`,
        context.statusCode,
      ),
  });
  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "Motion Brain API",
        version: "1.0.0",
        description:
          "Native motion transport. See /developer for WebSocket and coordinate contracts.",
      },
      servers: [{ url: config.PUBLIC_BASE_URL }],
      components: {
        securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
      },
    },
  });
  await app.register(swaggerUI, { routePrefix: "/docs" });
  await app.register(websocket, {
    options: {
      maxPayload: config.MAX_WS_PAYLOAD_BYTES,
      perMessageDeflate: false,
    },
  });
  describeRoutes(app);
  const gateway = new Gateway(app, sessions, metrics, config);
  gateway.register();
  registerRoutes(app, config, sessions, metrics, gateway);
  app.get("/openapi.json", () => app.swagger());
  app.addHook("onRequest", async (req) => {
    (req as any).motionStart = performance.now();
    metrics.inc("http_requests_total");
    if (!originAllowed(req.headers.origin, config))
      throw new AppError("ORIGIN_DENIED", "Origin is not allowed.", 403);
  });
  app.addHook("onResponse", async (req, reply) => {
    metrics.observe(
      "http_duration_ms",
      performance.now() - (req as any).motionStart,
    );
    if (reply.statusCode >= 400) metrics.inc("http_errors_total");
  });
  app.setErrorHandler<import("fastify").FastifyError>((error, req, reply) => {
    const status = error instanceof ZodError ? 400 : (error.statusCode ?? 500);
    metrics.inc("errors_total");
    if (status >= 500) req.log.error({ err: error }, "Request failed");
    reply
      .status(status)
      .send({
        success: false,
        error: {
          code:
            error instanceof AppError
              ? error.code
              : error instanceof ZodError || error.validation
                ? "VALIDATION_ERROR"
                : status === 429
                  ? "RATE_LIMIT"
                  : status >= 500
                    ? "INTERNAL_ERROR"
                    : "REQUEST_ERROR",
          message:
            status >= 500
              ? "The service could not complete this request."
              : error instanceof ZodError
                ? "Request validation failed."
                : error.message,
          requestId: req.id,
        },
      });
  });
  const root = resolve("dist/public");
  if (existsSync(root)) {
    await app.register(staticFiles, { root });
    app.setNotFoundHandler((req, reply) => {
      if (
        req.method === "GET" &&
        !req.url.startsWith("/api/") &&
        !req.url.startsWith("/ws")
      )
        return reply.sendFile("index.html");
      return reply
        .code(404)
        .send({
          success: false,
          error: {
            code: "NOT_FOUND",
            message: "Endpoint not found.",
            requestId: req.id,
          },
        });
    });
  } else
    app.setNotFoundHandler((req, reply) =>
      reply
        .code(404)
        .send({
          success: false,
          error: {
            code: "NOT_FOUND",
            message:
              "Endpoint not found. Build the frontend before serving browser pages.",
            requestId: req.id,
          },
        }),
    );
  let redis: RedisAdapter | undefined;
  if (config.CACHE_DRIVER === "redis") {
    redis = new RedisAdapter(config.REDIS_URL);
    await redis.connect();
    app.log.warn(
      "Redis adapter enabled. Session authority remains local: use a single instance.",
    );
  }
  const timer = setInterval(() => {
    try {
      db.transaction(() => {
        sessions.cleanup();
        const active = db
          .prepare(
            "SELECT id FROM sessions WHERE status NOT IN ('closed','expired')",
          )
          .all() as { id: string }[];
        for (const { id } of active) {
          const session = sessions.public(sessions.get(id, true));
          db.prepare(
            "INSERT OR REPLACE INTO session_metrics VALUES(?,?,?)",
          ).run(
            session.sessionId,
            JSON.stringify({
              connectedControllers: session.connectedControllerCount,
              hostConnected: session.hostConnected,
              packets: gateway.sessionStats.get(id) ?? {
                received: 0,
                forwarded: 0,
                dropped: 0,
              },
            }),
            Date.now(),
          );
        }
      })();
      if (redis) {
        void redis
          .set("motion-brain:overview", metrics.snapshot(), 10000)
          .catch((error) =>
            app.log.warn({ err: error }, "Redis snapshot failed"),
          );
        void redis
          .publish("motion-brain:status", {
            serverTime: Date.now(),
            connections: gateway.clients.size,
          })
          .catch((error) =>
            app.log.warn({ err: error }, "Redis publish failed"),
          );
      }
    } catch (error) {
      metrics.inc("storage_errors_total");
      app.log.error({ err: error }, "Cleanup failed");
    }
  }, 5000);
  timer.unref();
  app.addHook("preClose", async () => gateway.close());
  app.addHook("onClose", async () => {
    clearInterval(timer);
    gateway.close();
    sessions.cleanup();
    await redis?.close();
    db.close();
  });
  return { app, config, db, sessions, metrics, gateway };
}
