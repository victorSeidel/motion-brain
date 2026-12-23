import type { DB } from "../database/index.js";
import type { Config } from "../config/index.js";
import type { Session, Controller } from "../types/index.js";
import { id, secret, hash, equal, pairingCode } from "../security/index.js";
import { AppError } from "../utils/errors.js";
import { MemoryCache } from "../cache/index.js";
import { createSessionSchema, pairSchema } from "../validation/index.js";
import type { z } from "zod";
export class Sessions {
  active = new MemoryCache<Session>(10000, 30000);
  codes = new MemoryCache<string>(10000, 30000);
  activity = new Map<string, number>();
  monotonicActivity = new Map<string, number>();
  disconnect: (sessionId: string, controllerId?: string) => void = () => {};
  constructor(
    public db: DB,
    public config: Config,
  ) {}
  event(event: string, sessionId?: string, controllerId?: string) {
    this.db
      .prepare(
        "INSERT INTO connection_events(session_id,controller_id,event,created_at) VALUES(?,?,?,?)",
      )
      .run(sessionId ?? null, controllerId ?? null, event, Date.now());
  }
  audit(action: string, detail: unknown) {
    this.db
      .prepare("INSERT INTO audit_logs(action,detail,created_at) VALUES(?,?,?)")
      .run(action, JSON.stringify(detail), Date.now());
  }
  uniqueCode() {
    for (let i = 0; i < 100; i++) {
      const code = pairingCode();
      if (!this.db.prepare("SELECT 1 FROM sessions WHERE code=?").get(code))
        return code;
    }
    throw new AppError("CAPACITY", "Pairing code capacity reached", 503);
  }
  create(input: z.infer<typeof createSessionSchema>) {
    const count = (
      this.db
        .prepare(
          "SELECT count(*) n FROM sessions WHERE status NOT IN ('closed','expired')",
        )
        .get() as {
        n: number;
      }
    ).n;
    if (count >= this.config.MAX_ACTIVE_SESSIONS)
      throw new AppError("CAPACITY", "Session limit reached", 503);
    if (input.maxControllers > this.config.MAX_CONTROLLERS_PER_SESSION)
      throw new AppError("LIMIT", "Too many controllers");
    const now = Date.now(),
      token = secret(),
      sessionId = id(),
      code = this.uniqueCode();
    this.db
      .prepare(
        "INSERT INTO sessions(id,code,host_hash,game_id,game_name,protocol,status,created_at,expires_at,last_activity,max_controllers,metadata) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        sessionId,
        code,
        hash(token, this.config.TOKEN_SECRET),
        input.gameId,
        input.gameName,
        "1.0",
        "waiting_for_host",
        now,
        now + this.config.SESSION_TTL_SECONDS * 1000,
        now,
        input.maxControllers,
        JSON.stringify({
          ...input.metadata,
          controllerType: input.controllerType,
        }),
      );
    this.event("session_created", sessionId);
    const s = this.get(sessionId);
    return {
      ...this.public(s),
      hostToken: token,
      controllerUrl: `${this.config.PUBLIC_BASE_URL}/controller/${code}`,
      websocketUrl: this.wsUrl(),
      protocolVersion: "1.0",
    };
  }
  wsUrl() {
    return this.config.PUBLIC_BASE_URL.replace(/^http/, "ws") + "/ws";
  }
  get(sessionId: string, allowClosed = false): Session {
    let s = this.active.get(sessionId);
    if (!s) {
      s = this.db
        .prepare("SELECT * FROM sessions WHERE id=?")
        .get(sessionId) as Session | undefined;
      if (!s)
        throw new AppError(
          "SESSION_NOT_FOUND",
          "The requested session does not exist.",
          404,
        );
      this.active.set(sessionId, s);
    }
    const now = Date.now(),
      last = this.activity.get(s.id) ?? s.last_activity;
    if (
      !["closed", "expired"].includes(s.status) &&
      (s.expires_at <= now ||
        (this.monotonicActivity.has(s.id)
          ? performance.now() - this.monotonicActivity.get(s.id)!
          : now - last) >
          this.config.SESSION_IDLE_TIMEOUT_SECONDS * 1000)
    ) {
      this.close(s.id, "expired");
      s.status = "expired";
    }
    if (!allowClosed && ["closed", "expired"].includes(s.status))
      throw new AppError("SESSION_EXPIRED", "Session has ended.", 410);
    return s;
  }
  host(sessionId: string, token: string) {
    const s = this.get(sessionId);
    if (!equal(s.host_hash, hash(token, this.config.TOKEN_SECRET)))
      throw new AppError("UNAUTHORIZED", "Invalid host credential.", 401);
    return s;
  }
  controller(controllerId: string, token: string) {
    const c = this.db
      .prepare("SELECT * FROM controllers WHERE id=?")
      .get(controllerId) as Controller | undefined;
    if (
      !c ||
      c.revoked ||
      !equal(c.token_hash, hash(token, this.config.TOKEN_SECRET))
    )
      throw new AppError("UNAUTHORIZED", "Invalid controller credential.", 401);
    this.get(c.session_id);
    if (
      !c.connected &&
      Date.now() - c.last_seen > this.config.RECONNECT_GRACE_SECONDS * 1000
    )
      throw new AppError(
        "RECONNECT_EXPIRED",
        "Pair again after the reconnection grace period.",
        410,
      );
    return c;
  }
  public(s: Session) {
    return {
      sessionId: s.id,
      pairingCode: s.code,
      gameId: s.game_id,
      gameName: s.game_name,
      protocolVersion: s.protocol,
      status: s.status,
      createdAt: new Date(s.created_at).toISOString(),
      expiresAt: new Date(s.expires_at).toISOString(),
      lastActivityAt: new Date(
        this.activity.get(s.id) ?? s.last_activity,
      ).toISOString(),
      maxControllers: s.max_controllers,
      connectedControllerCount: (
        this.db
          .prepare(
            "SELECT count(*) n FROM controllers WHERE session_id=? AND connected=1 AND revoked=0",
          )
          .get(s.id) as {
          n: number;
        }
      ).n,
      hostConnected: !!s.host_connected,
      metadata: JSON.parse(s.metadata),
    };
  }
  pair(input: z.infer<typeof pairSchema>) {
    return this.db.transaction(() => {
      const cachedId = this.codes.get(input.pairingCode);
      const found = cachedId
        ? { id: cachedId }
        : (this.db
            .prepare("SELECT id FROM sessions WHERE code=?")
            .get(input.pairingCode) as
            | {
                id: string;
              }
            | undefined);
      if (!found)
        throw new AppError(
          "INVALID_PAIRING_CODE",
          "Pairing code is invalid.",
          404,
        );
      const s = this.get(found.id);
      this.codes.set(input.pairingCode, s.id);
      this.db
        .prepare(
          "UPDATE controllers SET revoked=1 WHERE session_id=? AND connected=0 AND last_seen<?",
        )
        .run(s.id, Date.now() - this.config.RECONNECT_GRACE_SECONDS * 1000);
      const count = (
        this.db
          .prepare(
            "SELECT count(*) n FROM controllers WHERE session_id=? AND revoked=0",
          )
          .get(s.id) as {
          n: number;
        }
      ).n;
      if (count >= s.max_controllers)
        throw new AppError(
          "SESSION_FULL",
          "All controller slots are occupied.",
          409,
        );
      const controllerId = id(),
        token = secret(),
        now = Date.now();
      this.db
        .prepare("INSERT INTO controllers VALUES(?,?,?,?,?,?,?,0,0)")
        .run(
          controllerId,
          s.id,
          hash(token, this.config.TOKEN_SECRET),
          input.deviceName,
          input.controllerType,
          now,
          now,
        );
      this.touch(s.id);
      this.event("controller_paired", s.id, controllerId);
      return {
        sessionId: s.id,
        controllerId,
        controllerToken: token,
        websocketUrl: this.wsUrl(),
        status: "paired",
      };
    })();
  }
  touch(sessionId: string) {
    this.activity.set(sessionId, Date.now());
    this.monotonicActivity.set(sessionId, performance.now());
  }
  state(sessionId: string, status: Session["status"]) {
    this.db
      .prepare("UPDATE sessions SET status=? WHERE id=?")
      .run(status, sessionId);
    this.active.delete(sessionId);
  }
  connection(
    sessionId: string,
    controllerId: string | undefined,
    connected: boolean,
  ) {
    const existing = this.get(sessionId, true);
    if (["closed", "expired"].includes(existing.status)) {
      this.activity.delete(sessionId);
      this.monotonicActivity.delete(sessionId);
      return;
    }
    const now = Date.now();
    if (controllerId)
      this.db
        .prepare("UPDATE controllers SET connected=?,last_seen=? WHERE id=?")
        .run(+connected, now, controllerId);
    else
      this.db
        .prepare("UPDATE sessions SET host_connected=? WHERE id=?")
        .run(+connected, sessionId);
    this.active.delete(sessionId);
    this.touch(sessionId);
    const s = this.get(sessionId, true);
    if (!["closed", "expired", "paused"].includes(s.status)) {
      const count = (
        this.db
          .prepare(
            "SELECT count(*) n FROM controllers WHERE session_id=? AND connected=1 AND revoked=0",
          )
          .get(sessionId) as {
          n: number;
        }
      ).n;
      this.state(
        sessionId,
        s.host_connected
          ? count
            ? "connected"
            : "waiting_for_controller"
          : connected
            ? "waiting_for_host"
            : "disconnected",
      );
    }
    this.event(
      connected ? "connected" : "disconnected",
      sessionId,
      controllerId,
    );
  }
  close(sessionId: string, status: "closed" | "expired" = "closed") {
    this.db
      .prepare("UPDATE sessions SET status=?,host_connected=0 WHERE id=?")
      .run(status, sessionId);
    this.db
      .prepare(
        "UPDATE controllers SET revoked=1,connected=0 WHERE session_id=?",
      )
      .run(sessionId);
    this.active.delete(sessionId);
    this.activity.delete(sessionId);
    this.monotonicActivity.delete(sessionId);
    this.disconnect(sessionId);
    this.event(status, sessionId);
  }
  revoke(controllerId: string) {
    const c = this.db
      .prepare("SELECT * FROM controllers WHERE id=?")
      .get(controllerId) as Controller | undefined;
    if (!c)
      throw new AppError("CONTROLLER_NOT_FOUND", "Controller not found", 404);
    this.db
      .prepare("UPDATE controllers SET revoked=1,connected=0 WHERE id=?")
      .run(controllerId);
    this.disconnect(c.session_id, c.id);
    this.event("credential_revoked", c.session_id, c.id);
  }
  refresh(s: Session) {
    const max = s.created_at + this.config.SESSION_TTL_SECONDS * 2000;
    const expiry = Math.min(
      Date.now() + this.config.SESSION_TTL_SECONDS * 1000,
      max,
    );
    this.db
      .prepare("UPDATE sessions SET expires_at=? WHERE id=?")
      .run(expiry, s.id);
    this.active.delete(s.id);
    this.touch(s.id);
    return this.public(this.get(s.id));
  }
  regenerate(s: Session) {
    const code = this.uniqueCode();
    this.db.prepare("UPDATE sessions SET code=? WHERE id=?").run(code, s.id);
    this.codes.delete(s.code);
    this.codes.set(code, s.id);
    this.active.delete(s.id);
    return {
      pairingCode: code,
      controllerUrl: `${this.config.PUBLIC_BASE_URL}/controller/${code}`,
    };
  }
  cleanup() {
    const rows = this.db
      .prepare(
        "SELECT id FROM sessions WHERE status NOT IN ('closed','expired')",
      )
      .all() as {
      id: string;
    }[];
    for (const s of rows) this.get(s.id, true);
    for (const [key, last] of this.activity) {
      const cached = this.active.get(key);
      this.db
        .prepare("UPDATE sessions SET last_activity=? WHERE id=?")
        .run(last, key);
      if (cached?.status === "active")
        this.db
          .prepare(
            "UPDATE sessions SET status='active' WHERE id=? AND status='connected'",
          )
          .run(key);
    }
    const cutoff = Date.now() - this.config.DATA_RETENTION_DAYS * 86400000;
    this.db
      .prepare("DELETE FROM connection_events WHERE created_at<?")
      .run(cutoff);
    this.db.prepare("DELETE FROM audit_logs WHERE created_at<?").run(cutoff);
    this.db
      .prepare(
        "DELETE FROM sessions WHERE status IN ('closed','expired') AND expires_at<?",
      )
      .run(cutoff);
    this.active.cleanup();
    this.codes.cleanup();
  }
  list() {
    return (
      this.db
        .prepare("SELECT * FROM sessions ORDER BY created_at DESC LIMIT 200")
        .all() as Session[]
    ).map((s) => this.public(s));
  }
}
