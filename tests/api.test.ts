import { beforeEach, afterEach, describe, it, expect } from "vitest";
import { buildApp } from "../src/server/app.js";
import { loadConfig } from "../src/config/index.js";
import { passwordHash } from "../src/security/index.js";
let service: Awaited<ReturnType<typeof buildApp>>;
beforeEach(async () => {
  service = await buildApp(
    loadConfig({
      NODE_ENV: "test",
      DATABASE_PATH: ":memory:",
      LOG_LEVEL: "silent",
      TOKEN_SECRET: "test-key-".repeat(5),
      ADMIN_PASSWORD_HASH: passwordHash("admin-test"),
      ALLOW_DIAGNOSTIC_ENDPOINTS: true,
      ALLOW_NULL_ORIGIN: true,
    }),
  );
  await service.app.ready();
});
afterEach(async () => {
  await service.app.close();
});
const body = { gameId: "test", gameName: "Test game" };
async function create() {
  const r = await service.app.inject({
    method: "POST",
    url: "/api/v1/sessions",
    payload: body,
  });
  expect(r.statusCode).toBe(201);
  return r.json().data;
}
describe("HTTP and persistent repository", () => {
  it("creates isolated credentials, pairs and authenticates", async () => {
    const s = await create();
    expect(s.hostToken).toBeTruthy();
    expect(s.controllerUrl).not.toContain(s.hostToken);
    const paired = await service.app.inject({
      method: "POST",
      url: "/api/v1/controllers/pair",
      payload: { pairingCode: s.pairingCode, deviceName: "Phone" },
    });
    expect(paired.statusCode).toBe(200);
    const c = paired.json().data;
    expect(c.controllerToken).not.toBe(s.hostToken);
    expect(
      service.sessions.controller(c.controllerId, c.controllerToken).session_id,
    ).toBe(s.sessionId);
    const stored = service.db
      .prepare("SELECT token_hash FROM controllers WHERE id=?")
      .get(c.controllerId) as {
      token_hash: string;
    };
    expect(stored.token_hash).not.toBe(c.controllerToken);
    const state = await service.app.inject({
      url: "/api/v1/sessions/" + s.sessionId,
      headers: { authorization: "Bearer " + s.hostToken },
    });
    expect(state.statusCode).toBe(200);
    expect(state.json().data.hostToken).toBeUndefined();
  });
  it("rejects unauthorized hosts and cross-session credentials", async () => {
    const a = await create(),
      b = await create();
    for (const token of ["", a.hostToken]) {
      const r = await service.app.inject({
        url: "/api/v1/sessions/" + b.sessionId,
        headers: token ? { authorization: "Bearer " + token } : {},
      });
      expect(r.statusCode).toBe(401);
      expect(r.json().error.requestId).toBeTruthy();
    }
  });
  it("enforces session capacity and code regeneration", async () => {
    const s = await create();
    const pair = () =>
      service.app.inject({
        method: "POST",
        url: "/api/v1/controllers/pair",
        payload: { pairingCode: s.pairingCode, deviceName: "Phone" },
      });
    expect((await pair()).statusCode).toBe(200);
    expect((await pair()).statusCode).toBe(409);
    const r = await service.app.inject({
      method: "POST",
      url: `/api/v1/sessions/${s.sessionId}/regenerate-code`,
      headers: { authorization: "Bearer " + s.hostToken },
    });
    expect(r.json().data.pairingCode).not.toBe(s.pairingCode);
    expect((await pair()).statusCode).toBe(404);
  });
  it("expires sessions and denies old credentials", async () => {
    const s = await create();
    service.db
      .prepare("UPDATE sessions SET expires_at=? WHERE id=?")
      .run(Date.now() - 1000, s.sessionId);
    service.sessions.active.delete(s.sessionId);
    const r = await service.app.inject({
      url: "/api/v1/sessions/" + s.sessionId,
      headers: { authorization: "Bearer " + s.hostToken },
    });
    expect(r.statusCode).toBe(410);
    expect(service.sessions.get(s.sessionId, true).status).toBe("expired");
  });
  it("applies schema migrations safely and enforces foreign keys", () => {
    expect(
      service.db.prepare("SELECT version FROM schema_migrations").all(),
    ).toEqual([{ version: 1 }]);
    expect(service.db.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(service.db.pragma("integrity_check")).toEqual([
      { integrity_check: "ok" },
    ]);
    expect(() =>
      service.db
        .prepare("INSERT INTO controllers VALUES(?,?,?,?,?,?,?,0,0)")
        .run("x", "missing", "hash", "Phone", "motion-paddle", 0, 0),
    ).toThrow();
  });
  it("supports null-origin preflight only when explicitly enabled", async () => {
    const r = await service.app.inject({
      method: "OPTIONS",
      url: "/api/v1/sessions",
      headers: {
        origin: "null",
        "access-control-request-method": "POST",
        "access-control-request-headers":
          "content-type,authorization,x-signal-bench",
      },
    });
    expect(r.statusCode).toBe(204);
    expect(r.headers["access-control-allow-origin"]).toBe("null");
    expect(r.headers["access-control-allow-credentials"]).toBeUndefined();
    const denied = await service.app.inject({
      url: "/api/v1/info",
      headers: { origin: "https://untrusted.invalid" },
    });
    expect(denied.statusCode).toBe(403);
  });
  it("protects administrative data and metrics", async () => {
    expect(
      (await service.app.inject("/api/v1/admin/overview")).statusCode,
    ).toBe(401);
    const r = await service.app.inject({
      url: "/api/v1/admin/overview",
      headers: { authorization: "Bearer admin-test" },
    });
    expect(r.statusCode).toBe(200);
    expect(JSON.stringify(r.json())).not.toContain("token_hash");
    expect((await service.app.inject("/metrics")).statusCode).toBe(401);
  });
  it("echoes JSON and returns actual diagnostic request information", async () => {
    const r = await service.app.inject({
      method: "POST",
      url: "/api/v1/diagnostics/echo",
      payload: { pitch: 18, yaw: -32, roll: 8 },
    });
    expect(r.json().data.pitch).toBe(18);
    const ping = await service.app.inject("/api/v1/diagnostics/ping");
    expect(ping.json().data.serverTime).toBeGreaterThan(0);
    expect(ping.json().data.requestId).toBeTruthy();
  });
  it("rejects oversized and malformed bodies", async () => {
    expect(
      (
        await service.app.inject({
          method: "POST",
          url: "/api/v1/sessions",
          payload: { ...body, maxControllers: 5 },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await service.app.inject({
          method: "POST",
          url: "/api/v1/diagnostics/echo",
          payload: { value: "x".repeat(17000) },
        })
      ).statusCode,
    ).toBe(413);
  });
  it("rate limits session creation", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 21; i++)
      codes.push(
        (
          await service.app.inject({
            method: "POST",
            url: "/api/v1/sessions",
            payload: body,
          })
        ).statusCode,
      );
    expect(codes.at(-1)).toBe(429);
  });
  it("exports an OpenAPI 3.1 document", async () => {
    const r = await service.app.inject("/openapi.json");
    expect(r.json().openapi).toBe("3.1.0");
    expect(r.json().paths["/api/v1/controllers/pair"]).toBeTruthy();
  });
});
