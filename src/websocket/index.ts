import type { FastifyInstance, FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import type { Config } from "../config/index.js";
import type { Sessions } from "../sessions/index.js";
import type { Metrics } from "../metrics/index.js";
import { authSchema, motionSchema, messages } from "../validation/index.js";
import {
  originAllowed,
  evaluateOrigin,
  logOriginDecision,
} from "../middleware/origin.js";
import { id } from "../security/index.js";
import { MemoryCache } from "../cache/index.js";
import { AppError } from "../utils/errors.js";
type Role = "host" | "controller" | "observer";
interface Client {
  id: string;
  socket: WebSocket;
  sessionId?: string;
  controllerId?: string;
  role?: Role;
  alive: boolean;
  count: number;
  window: number;
  motionCount: number;
  hapticAt: number;
  pending?: string;
  authTimer: ReturnType<typeof setTimeout>;
  pingAt?: number;
}
export class Gateway {
  clients = new Map<string, Client>();
  diagnostics = new Set<WebSocket>();
  latest = new MemoryCache<unknown>(4000, 60000);
  sequences = new MemoryCache<{
    seq: number;
    timestamp: number;
  }>(4000, 180000);
  sessionStats = new MemoryCache<{
    received: number;
    forwarded: number;
    dropped: number;
  }>(1000, 86400000);
  ipRates = new MemoryCache<{
    count: number;
  }>(10000, 60000);
  private timer: ReturnType<typeof setInterval>;
  private flushTimer: ReturnType<typeof setInterval>;
  constructor(
    private app: FastifyInstance,
    private sessions: Sessions,
    private metrics: Metrics,
    private config: Config,
  ) {
    sessions.disconnect = (s, c) => {
      for (const client of this.clients.values())
        if (client.sessionId === s && (!c || client.controllerId === c)) {
          this.send(client, {
            type: "session_closed",
            sessionId: s,
            reason: c ? "credential_revoked" : "session_ended",
          });
          client.socket.close(4001, "Session ended");
        }
    };
    this.timer = setInterval(
      () => this.heartbeat(),
      config.WS_HEARTBEAT_INTERVAL_MS,
    );
    this.timer.unref();
    this.flushTimer = setInterval(() => {
      for (const target of this.clients.values())
        if (
          target.pending &&
          target.socket.readyState === 1 &&
          target.socket.bufferedAmount < 32768
        ) {
          target.socket.send(
            JSON.stringify({
              ...JSON.parse(target.pending),
              serverForwardTimestamp: Date.now(),
            }),
          );
          target.pending = undefined;
          this.metrics.inc("motion_forwarded_total");
          const stats = target.sessionId
            ? this.sessionStats.get(target.sessionId)
            : undefined;
          if (stats) stats.forwarded++;
        }
    }, 10);
    this.flushTimer.unref();
  }
  register() {
    this.app.get("/ws", { websocket: true }, (socket, req) => {
      this.logUpgrade(req);
      this.accept(socket, req.headers.origin, req.ip);
    });
    if (this.config.ALLOW_DIAGNOSTIC_ENDPOINTS)
      this.app.get("/ws/diagnostics", { websocket: true }, (socket, req) => {
        this.logUpgrade(req);
        this.diagnostic(socket, req.headers.origin, req.ip);
      });
  }
  private logUpgrade(req: FastifyRequest) {
    logOriginDecision(
      req.log,
      req.originDecision ?? evaluateOrigin(req.headers.origin, this.config),
      {
        transport: "websocket",
        httpStatus: 101,
        websocketUpgradeResult: "accepted",
      },
    );
  }
  private admission(socket: WebSocket, origin: string | undefined, ip: string) {
    if (!originAllowed(origin, this.config)) {
      socket.close(1008, "Origin denied");
      return false;
    }
    const rate = this.ipRates.get(ip) ?? { count: 0 };
    rate.count++;
    if (rate.count === 1) this.ipRates.set(ip, rate);
    if (
      rate.count > 30 ||
      this.clients.size + this.diagnostics.size >= this.config.MAX_CONNECTIONS
    ) {
      socket.close(1013, "Connection limit");
      return false;
    }
    return true;
  }
  private accept(socket: WebSocket, origin: string | undefined, ip: string) {
    if (!this.admission(socket, origin, ip)) return;
    const client: Client = {
      id: id(),
      socket,
      alive: true,
      count: 0,
      window: performance.now(),
      motionCount: 0,
      hapticAt: -Infinity,
      authTimer: setTimeout(
        () => socket.close(4003, "Authentication timeout"),
        this.config.WS_AUTH_TIMEOUT_MS,
      ),
    };
    this.clients.set(client.id, client);
    this.metrics.inc("ws_connections_total");
    socket.on("pong", () => {
      client.alive = true;
      if (client.pingAt)
        this.metrics.observe("ws_rtt_ms", performance.now() - client.pingAt);
    });
    socket.on("error", () => this.metrics.inc("ws_errors_total"));
    socket.on("message", (raw, isBinary) => {
      try {
        if (isBinary)
          throw new AppError("INVALID_MESSAGE", "JSON text required");
        const now = performance.now();
        if (now - client.window >= 1000) {
          client.window = now;
          client.count = 0;
          client.motionCount = 0;
        }
        if (++client.count > this.config.MAX_MOTION_HZ + 20) {
          this.metrics.inc("rate_limit_violations_total");
          socket.close(1008, "Rate limit");
          return;
        }
        const input = JSON.parse(raw.toString());
        if (!client.role) {
          this.authenticate(client, input);
          return;
        }
        if (
          input?.type === "motion" &&
          ++client.motionCount > this.config.MAX_MOTION_HZ
        ) {
          this.metrics.inc("rate_limit_violations_total");
          socket.close(1008, "Motion rate limit");
          return;
        }
        this.message(client, input);
      } catch (err) {
        this.metrics.inc("invalid_messages_total");
        const error = err as Error;
        this.send(client, {
          type: client.role ? "error" : "auth_error",
          code: err instanceof AppError ? err.code : "INVALID_MESSAGE",
          message:
            err instanceof AppError
              ? error.message
              : "Invalid JSON or message schema.",
        });
        if (!client.role) {
          this.metrics.inc("auth_failures_total");
          try {
            this.sessions.audit("websocket_auth_failed", {
              connectionId: client.id,
              code: err instanceof AppError ? err.code : "INVALID_MESSAGE",
            });
          } catch {
            this.metrics.inc("storage_errors_total");
          }
          socket.close(4003, "Authentication failed");
        }
      }
    });
    socket.on("close", () => {
      clearTimeout(client.authTimer);
      this.clients.delete(client.id);
      if (client.sessionId && client.role !== "observer") {
        try {
          this.sessions.connection(
            client.sessionId,
            client.controllerId,
            false,
          );
          this.broadcast(
            client.sessionId,
            {
              type: client.controllerId
                ? "controller_disconnected"
                : "session_state",
              controllerId: client.controllerId,
              status: "disconnected",
            },
            client.id,
          );
        } catch {
          this.metrics.inc("storage_errors_total");
        }
      }
      if (client.controllerId) this.latest.delete(client.controllerId);
    });
  }
  private authenticate(c: Client, input: unknown) {
    const a = authSchema.parse(input);
    if (a.role === "controller") {
      if (!a.controllerId)
        throw new AppError("UNAUTHORIZED", "controllerId required", 401);
      const controller = this.sessions.controller(a.controllerId, a.token);
      if (controller.session_id !== a.sessionId)
        throw new AppError("UNAUTHORIZED", "Session mismatch", 401);
      const old = [...this.clients.values()].find(
        (x) => x.controllerId === a.controllerId,
      );
      if (old)
        throw new AppError(
          "ALREADY_CONNECTED",
          "Controller is already connected",
          409,
        );
      c.controllerId = a.controllerId;
    } else {
      this.sessions.host(a.sessionId, a.token);
      if (
        a.role === "host" &&
        [...this.clients.values()].some(
          (x) => x.sessionId === a.sessionId && x.role === "host",
        )
      )
        throw new AppError(
          "HOST_CONNECTED",
          "A host is already connected",
          409,
        );
      if (
        a.role === "observer" &&
        [...this.clients.values()].filter(
          (x) => x.sessionId === a.sessionId && x.role === "observer",
        ).length >= 4
      )
        throw new AppError("OBSERVER_LIMIT", "Observer limit reached", 409);
    }
    c.role = a.role;
    c.sessionId = a.sessionId;
    clearTimeout(c.authTimer);
    const reconnect = c.controllerId
      ? !!this.sequences.get(c.controllerId)
      : false;
    if (c.role !== "observer")
      this.sessions.connection(a.sessionId, c.controllerId, true);
    this.send(c, {
      type: "auth_ok",
      protocolVersion: "1.0",
      clientId: c.id,
      sessionId: c.sessionId,
      role: c.role,
      serverTime: Date.now(),
    });
    this.send(c, {
      type: "session_state",
      ...this.sessions.public(this.sessions.get(a.sessionId)),
    });
    this.broadcast(
      a.sessionId,
      {
        type: c.controllerId
          ? reconnect
            ? "controller_reconnected"
            : "controller_connected"
          : "session_state",
        controllerId: c.controllerId,
        hostConnected: c.role === "host" ? true : undefined,
        status: this.sessions.get(a.sessionId).status,
      },
      c.id,
    );
  }
  private message(c: Client, input: any) {
    const session = this.sessions.get(c.sessionId!);
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new AppError("INVALID_MESSAGE", "Message must be an object");
    if (input.type === "motion") {
      if (c.role !== "controller")
        throw new AppError("FORBIDDEN", "Only controllers send motion", 403);
      const start = performance.now(),
        packet = motionSchema.parse(input),
        last = this.sequences.get(c.controllerId!);
      this.metrics.inc("motion_incoming_total");
      const stats = this.sessionStats.get(c.sessionId!) ?? {
        received: 0,
        forwarded: 0,
        dropped: 0,
      };
      stats.received++;
      this.sessionStats.set(c.sessionId!, stats);
      if (
        last &&
        (packet.seq <= last.seq || packet.timestamp < last.timestamp)
      ) {
        this.metrics.inc(
          packet.seq === last.seq
            ? "duplicate_packets_total"
            : "stale_packets_total",
        );
        this.metrics.inc("dropped_packets_total");
        stats.dropped++;
        return;
      }
      if (last && packet.seq > last.seq + 1)
        this.metrics.inc("sequence_gaps_total", packet.seq - last.seq - 1);
      this.sequences.set(c.controllerId!, {
        seq: packet.seq,
        timestamp: packet.timestamp,
      });
      const receive = Date.now(),
        out = {
          ...packet,
          sessionId: c.sessionId,
          controllerId: c.controllerId,
          serverReceiveTimestamp: receive,
          serverForwardTimestamp: Date.now(),
        };
      this.latest.set(c.controllerId!, out);
      this.sessions.touch(c.sessionId!);
      if (session.status === "paused") return;
      if (session.status === "connected") session.status = "active";
      const data = JSON.stringify(out);
      for (const target of this.clients.values())
        if (
          target.socket.readyState === 1 &&
          target.sessionId === c.sessionId &&
          (target.role === "host" || target.role === "observer")
        ) {
          if (target.socket.bufferedAmount > 32768) {
            if (target.pending) {
              this.metrics.inc("dropped_packets_total");
              stats.dropped++;
            }
            target.pending = data;
            this.metrics.inc("congestion_events_total");
          } else {
            if (target.pending) {
              this.metrics.inc("dropped_packets_total");
              stats.dropped++;
            }
            target.pending = undefined;
            target.socket.send(data);
            this.metrics.inc("motion_forwarded_total");
            stats.forwarded++;
          }
        }
      this.metrics.observe("processing_ms", performance.now() - start);
      return;
    }
    const type = input.type as keyof typeof messages;
    const schema = Object.hasOwn(messages, type) ? messages[type] : undefined;
    if (!schema) throw new AppError("UNKNOWN_MESSAGE", "Unknown message type");
    const packet = schema.parse(input);
    if (type === "ping") {
      this.send(c, {
        type: "pong",
        timestamp: (packet as any).timestamp,
        nonce: (packet as any).nonce,
        serverTime: Date.now(),
      });
      return;
    }
    if (type === "pong") return;
    if (c.role === "observer")
      throw new AppError("FORBIDDEN", "Observers are read-only", 403);
    const fromController = [
      "button",
      "gesture",
      "calibration",
      "calibration_reset",
      "controller_status",
      "pause",
      "resume",
    ];
    const fromHost = [
      "haptic",
      "game_feedback",
      "calibration",
      "calibration_reset",
      "pause",
      "resume",
    ];
    if (!(c.role === "controller" ? fromController : fromHost).includes(type))
      throw new AppError(
        "FORBIDDEN",
        "Message is not permitted for this role",
        403,
      );
    if (type === "haptic") {
      if (performance.now() - c.hapticAt < 500)
        throw new AppError(
          "HAPTIC_RATE_LIMIT",
          "Wait before sending another vibration",
        );
      c.hapticAt = performance.now();
    }
    if (type === "pause" || type === "resume")
      this.sessions.state(c.sessionId!, type === "pause" ? "paused" : "active");
    this.sessions.touch(c.sessionId!);
    const out = {
      ...packet,
      sessionId: c.sessionId,
      controllerId: c.controllerId,
      serverTime: Date.now(),
    };
    for (const target of this.clients.values())
      if (
        target.sessionId === c.sessionId &&
        target.id !== c.id &&
        (c.role === "host"
          ? target.role === "controller"
          : target.role === "host" || target.role === "observer")
      )
        this.send(target, out);
  }
  send(c: Client, message: unknown) {
    if (c.socket.readyState !== 1) return;
    if (c.socket.bufferedAmount > 131072) {
      this.metrics.inc("dropped_packets_total");
      c.socket.close(1013, "Slow consumer; reconnect");
      return;
    }
    c.socket.send(JSON.stringify(message));
  }
  broadcast(sessionId: string, message: unknown, except?: string) {
    for (const c of this.clients.values())
      if (c.sessionId === sessionId && c.id !== except) this.send(c, message);
  }
  private heartbeat() {
    for (const c of this.clients.values()) {
      if (c.socket.readyState !== 1) continue;
      if (!c.alive) {
        c.socket.terminate();
        continue;
      }
      c.alive = false;
      c.pingAt = performance.now();
      c.socket.ping();
    }
    this.latest.cleanup();
    this.sequences.cleanup();
    this.ipRates.cleanup();
    this.sessionStats.cleanup();
  }
  private diagnostic(
    socket: WebSocket,
    origin: string | undefined,
    ip: string,
  ) {
    if (!this.admission(socket, origin, ip)) return;
    this.diagnostics.add(socket);
    let count = 0,
      start = performance.now();
    const close = setTimeout(
      () => socket.close(1000, "Diagnostic duration limit"),
      60000,
    );
    socket.on("error", () => {});
    socket.on("message", (raw, binary) => {
      if (performance.now() - start > 1000) {
        count = 0;
        start = performance.now();
      }
      if (++count > 10 || binary || Buffer.byteLength(raw.toString()) > 4096) {
        socket.close(1008, "Diagnostic limit");
        return;
      }
      try {
        const value = JSON.parse(raw.toString());
        if (typeof value !== "object" || value === null || Array.isArray(value))
          throw new Error();
        if (socket.bufferedAmount > 16384) {
          socket.close(1013, "Diagnostic congestion");
          return;
        }
        socket.send(
          JSON.stringify(
            value.type === "ping"
              ? {
                  type: "pong",
                  timestamp: value.timestamp,
                  serverTime: Date.now(),
                }
              : value,
          ),
        );
      } catch {
        socket.send(JSON.stringify({ type: "error", code: "INVALID_JSON" }));
      }
    });
    socket.on("close", () => {
      clearTimeout(close);
      this.diagnostics.delete(socket);
    });
  }
  close() {
    clearInterval(this.timer);
    clearInterval(this.flushTimer);
    for (const s of this.diagnostics) s.close(1001, "Server shutdown");
    for (const c of this.clients.values())
      c.socket.close(1001, "Server shutdown");
    this.latest.clear();
    this.sequences.clear();
    this.sessionStats.clear();
  }
}
