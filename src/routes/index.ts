import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Config } from "../config/index.js";
import type { Sessions } from "../sessions/index.js";
import type { Metrics } from "../metrics/index.js";
import type { Gateway } from "../websocket/index.js";
import { createSessionSchema, pairSchema } from "../validation/index.js";
import { passwordValid } from "../security/index.js";
import { AppError } from "../utils/errors.js";
import { profiles } from "../controllers/profiles.js";
import { z } from "zod";
import { evaluateOrigin, logOriginDecision } from "../middleware/origin.js";
export function registerRoutes(
  app: FastifyInstance,
  c: Config,
  s: Sessions,
  m: Metrics,
  g: Gateway,
) {
  const ok = (data: unknown) => ({ success: true, data });
  const bearer = (req: FastifyRequest) => {
    const a = req.headers.authorization;
    if (!a?.startsWith("Bearer ") || a.length > 512)
      throw new AppError("UNAUTHORIZED", "Bearer credential required.", 401);
    return a.slice(7);
  };
  const host = (req: FastifyRequest) =>
    s.host(
      (
        req.params as {
          sessionId: string;
        }
      ).sessionId,
      bearer(req),
    );
  const admin = async (req: FastifyRequest) => {
    if (!passwordValid(bearer(req), c.ADMIN_PASSWORD_HASH))
      throw new AppError(
        "UNAUTHORIZED",
        "Invalid administrator credential.",
        401,
      );
  };
  const protectedSchema = { security: [{ bearerAuth: [] }] };
  const objectBody = { type: "object", additionalProperties: true } as const;
  app.get(
    "/health",
    { schema: { tags: ["system"], summary: "Process liveness" } },
    () => ok({ status: "ok" }),
  );
  app.get(
    "/ready",
    { schema: { tags: ["system"], summary: "Database readiness" } },
    (_req, reply) => {
      try {
        s.db.prepare("SELECT 1").get();
        return ok({ status: "ready", database: "available" });
      } catch {
        reply.code(503);
        throw new AppError("NOT_READY", "Storage unavailable.", 503);
      }
    },
  );
  const capabilities = {
    controllerTypes: profiles,
    sensorFormats: ["quaternion-xyzw", "euler-zxy", "pitch-yaw-roll"],
    transports: ["websocket", "https", "sse-diagnostics"],
    limits: {
      maxControllers: c.MAX_CONTROLLERS_PER_SESSION,
      maxMotionHz: c.MAX_MOTION_HZ,
      defaultMotionHz: c.DEFAULT_MOTION_HZ,
      maxPayloadBytes: c.MAX_WS_PAYLOAD_BYTES,
    },
    diagnostics: c.ALLOW_DIAGNOSTIC_ENDPOINTS,
  };
  app.get("/api/v1/info", { schema: { tags: ["system"] } }, () =>
    ok({
      name: "Motion Brain",
      version: "1.0.0",
      protocolVersions: ["1.0"],
      capabilities,
      endpoints: {
        base: c.PUBLIC_BASE_URL,
        websocket: s.wsUrl(),
        docs: c.PUBLIC_BASE_URL + "/docs",
      },
    }),
  );
  app.get("/api/v1/capabilities", { schema: { tags: ["system"] } }, () =>
    ok(capabilities),
  );
  app.post(
    "/api/v1/sessions",
    {
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
      schema: {
        tags: ["sessions"],
        summary: "Create a session; host token is returned once",
        body: {
          type: "object",
          required: ["gameId", "gameName"],
          additionalProperties: false,
          properties: {
            gameId: { type: "string", minLength: 1, maxLength: 80 },
            gameName: { type: "string", minLength: 1, maxLength: 120 },
            protocolVersion: { type: "string", enum: ["1.0"] },
            maxControllers: { type: "integer", minimum: 1, maximum: 4 },
            controllerType: { type: "string", enum: profiles.map((x) => x.id) },
            metadata: objectBody,
          },
        },
      },
    },
    (req, reply) => {
      const result = s.create(createSessionSchema.parse(req.body));
      m.inc("sessions_created_total");
      reply.code(201);
      return ok(result);
    },
  );
  app.get(
    "/api/v1/sessions/:sessionId",
    { schema: { ...protectedSchema, tags: ["sessions"] } },
    (req) => ok(s.public(host(req))),
  );
  app.post(
    "/api/v1/sessions/:sessionId/close",
    { schema: { ...protectedSchema, tags: ["sessions"] } },
    (req) => {
      const session = host(req);
      s.close(session.id);
      return ok({ status: "closed" });
    },
  );
  app.post(
    "/api/v1/sessions/:sessionId/refresh",
    { schema: { ...protectedSchema, tags: ["sessions"] } },
    (req) => ok(s.refresh(host(req))),
  );
  app.post(
    "/api/v1/sessions/:sessionId/regenerate-code",
    { schema: { ...protectedSchema, tags: ["sessions"] } },
    (req) => ok(s.regenerate(host(req))),
  );
  app.post(
    "/api/v1/controllers/pair",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        tags: ["controllers"],
        body: {
          type: "object",
          required: ["pairingCode", "deviceName"],
          additionalProperties: false,
          properties: {
            pairingCode: { type: "string", minLength: 6, maxLength: 6 },
            deviceName: { type: "string", minLength: 1, maxLength: 80 },
            controllerType: { type: "string", enum: profiles.map((x) => x.id) },
            protocolVersion: { type: "string", enum: ["1.0"] },
          },
        },
      },
    },
    (req) => {
      m.inc("pairing_attempts_total");
      return ok(s.pair(pairSchema.parse(req.body)));
    },
  );
  app.get(
    "/api/v1/controllers/:controllerId",
    { schema: { ...protectedSchema, tags: ["controllers"] } },
    (req) => {
      const controller = s.controller(
        (req.params as any).controllerId,
        bearer(req),
      );
      return ok({
        controllerId: controller.id,
        sessionId: controller.session_id,
        connected: !!controller.connected,
        profile: controller.profile,
        deviceName: controller.device_name,
      });
    },
  );
  app.post(
    "/api/v1/controllers/:controllerId/disconnect",
    { schema: { ...protectedSchema, tags: ["controllers"] } },
    (req) => {
      const controller = s.controller(
        (req.params as any).controllerId,
        bearer(req),
      );
      s.revoke(controller.id);
      return ok({ status: "disconnected" });
    },
  );
  if (c.ALLOW_DIAGNOSTIC_ENDPOINTS) {
    app.get(
      "/api/v1/diagnostics/ping",
      { schema: { tags: ["diagnostics"] } },
      (req) => ok({ serverTime: Date.now(), requestId: req.id }),
    );
    app.post(
      "/api/v1/diagnostics/echo",
      { schema: { tags: ["diagnostics"], body: objectBody } },
      (req) => ok(req.body),
    );
    app.get(
      "/api/v1/diagnostics/cors",
      { schema: { tags: ["diagnostics"] } },
      (req) =>
        ok({
          origin: req.headers.origin ?? null,
          method: req.method,
          signalBenchHeader: req.headers["x-signal-bench"] ?? null,
          allowNullOrigin: c.ALLOW_NULL_ORIGIN,
        }),
    );
    let streams = 0;
    const openStreams = new Set<import("node:http").ServerResponse>();
    app.addHook("preClose", async () => {
      for (const response of openStreams) response.end();
    });
    app.get(
      "/api/v1/diagnostics/stream",
      {
        schema: { tags: ["diagnostics"] },
        config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
      },
      (req, reply) => {
        if (streams >= 20)
          throw new AppError("CAPACITY", "Stream capacity", 503);
        streams++;
        openStreams.add(reply.raw);
        logOriginDecision(
          req.log,
          req.originDecision ?? evaluateOrigin(req.headers.origin, c),
          { transport: "sse", httpStatus: 200 },
        );
        reply.hijack();
        // Hijacked SSE responses bypass onSend; preserve CORS, Vary and Helmet headers.
        for (const [name, value] of Object.entries(reply.getHeaders()))
          if (value !== undefined)
            reply.raw.setHeader(
              name,
              Array.isArray(value) ? value.map(String) : String(value),
            );
        reply.raw.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          "cross-origin-resource-policy": "cross-origin",
          "x-accel-buffering": "no",
          "x-request-id": req.id,
        });
        let n = 0;
        const timer = setInterval(() => {
          reply.raw.write(
            `data: ${JSON.stringify({ serverTime: Date.now(), seq: n++ })}\n\n`,
          );
          if (n >= 30) reply.raw.end();
        }, 1000);
        reply.raw.on("close", () => {
          clearInterval(timer);
          streams--;
          openStreams.delete(reply.raw);
        });
      },
    );
  }
  app.get(
    "/api/v1/admin/overview",
    { preHandler: admin, schema: { ...protectedSchema, tags: ["admin"] } },
    () =>
      ok({
        version: "1.0.0",
        ...m.snapshot(),
        database: {
          available: true,
          journalMode: s.db.pragma("journal_mode", { simple: true }),
        },
        cache: { sessionEntries: s.active.size, motionEntries: g.latest.size },
        connections: g.clients.size,
        hosts: [...g.clients.values()].filter((x) => x.role === "host").length,
        controllers: [...g.clients.values()].filter(
          (x) => x.role === "controller",
        ).length,
        sessions: s.list(),
        events: s.db
          .prepare("SELECT * FROM connection_events ORDER BY id DESC LIMIT 100")
          .all(),
        audit: s.db
          .prepare("SELECT * FROM audit_logs ORDER BY id DESC LIMIT 100")
          .all(),
        warnings: c.STORAGE_PERSISTENT
          ? []
          : [
              "Storage persistence is not confirmed. Data may be lost on restart or redeployment.",
            ],
      }),
  );
  app.get(
    "/api/v1/admin/sessions/:sessionId",
    { preHandler: admin, schema: { ...protectedSchema, tags: ["admin"] } },
    (req) => {
      const sessionId = (req.params as any).sessionId;
      return ok({
        session: s.public(s.get(sessionId, true)),
        controllers: s.db
          .prepare(
            "SELECT id,session_id,device_name,profile,created_at,last_seen,connected,revoked FROM controllers WHERE session_id=?",
          )
          .all(sessionId),
        metrics:
          s.db
            .prepare(
              "SELECT metrics,updated_at FROM session_metrics WHERE session_id=?",
            )
            .get(sessionId) ?? null,
      });
    },
  );
  app.post(
    "/api/v1/admin/sessions/:sessionId/close",
    { preHandler: admin, schema: { ...protectedSchema, tags: ["admin"] } },
    (req) => {
      const sessionId = (req.params as any).sessionId;
      s.get(sessionId, true);
      s.close(sessionId);
      s.audit("admin_close", { sessionId });
      return ok({ status: "closed" });
    },
  );
  app.post(
    "/api/v1/admin/controllers/:controllerId/revoke",
    { preHandler: admin, schema: { ...protectedSchema, tags: ["admin"] } },
    (req) => {
      s.revoke((req.params as any).controllerId);
      s.audit("admin_revoke", {
        controllerId: (req.params as any).controllerId,
      });
      return ok({ status: "revoked" });
    },
  );
  app.post(
    "/api/v1/admin/cleanup",
    { preHandler: admin, schema: { ...protectedSchema, tags: ["admin"] } },
    () => {
      s.cleanup();
      s.audit("admin_cleanup", {});
      return ok({ status: "complete" });
    },
  );
  const settingsSchema = z
    .object({
      maintenanceMessage: z.string().max(200).optional(),
      defaultControllerProfile: z
        .enum(["motion-paddle", "generic-motion", "steering-wheel"])
        .optional(),
    })
    .strict();
  app.get(
    "/api/v1/admin/settings",
    { preHandler: admin, schema: { ...protectedSchema, tags: ["admin"] } },
    () => ok(s.db.prepare("SELECT * FROM application_settings").all()),
  );
  app.post(
    "/api/v1/admin/settings",
    {
      preHandler: admin,
      schema: { ...protectedSchema, tags: ["admin"], body: objectBody },
    },
    (req) => {
      const settings = settingsSchema.parse(req.body);
      s.db.transaction(() => {
        for (const [key, value] of Object.entries(settings))
          s.db
            .prepare("INSERT OR REPLACE INTO application_settings VALUES(?,?)")
            .run(key, JSON.stringify(value));
      })();
      s.audit("settings_updated", settings);
      return ok(settings);
    },
  );
  app.get(
    "/metrics",
    { preHandler: admin, schema: { ...protectedSchema, tags: ["admin"] } },
    (_req, reply) =>
      reply.type("text/plain; version=0.0.4").send(m.prometheus()),
  );
}
