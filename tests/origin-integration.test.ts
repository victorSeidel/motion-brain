import { beforeAll, afterAll, afterEach, describe, it, expect } from "vitest";
import WebSocket from "ws";
import type { IncomingHttpHeaders } from "node:http";
import { buildApp } from "../src/server/app.js";
import { loadConfig } from "../src/config/index.js";
import { passwordHash } from "../src/security/index.js";
import { playgroundOrigin, originCases } from "./helpers/origins.js";

type Service = Awaited<ReturnType<typeof buildApp>>;
const sockets = new Set<WebSocket>();
let service: Service, base: string;
const settings = {
  NODE_ENV: "production",
  DATABASE_PATH: ":memory:",
  PUBLIC_BASE_URL: "https://motion-brain.onrender.com",
  CORS_ALLOWED_ORIGINS:
    "https://motion-brain.onrender.com,http://localhost:3000",
  CORS_ALLOWED_DOMAIN_SUFFIXES: "scf.usercontent.goog",
  ALLOW_DIAGNOSTIC_ENDPOINTS: true,
  ALLOW_NULL_ORIGIN: false,
  TOKEN_SECRET: "integration-only-stable-secret-32-chars-min",
  ADMIN_PASSWORD_HASH: passwordHash("integration-only-admin"),
  LOG_LEVEL: "silent",
  WS_AUTH_TIMEOUT_MS: 300,
};
async function start(overrides: Record<string, unknown> = {}) {
  const instance = await buildApp(loadConfig({ ...settings, ...overrides }));
  instance.app.get("/api/v1/test-error", () => {
    throw new Error("private-internal-detail");
  });
  instance.app.get(
    "/api/v1/test-rate",
    { config: { rateLimit: { max: 1, timeWindow: "1 minute" } } },
    () => ({ success: true, data: { ok: true } }),
  );
  await instance.app.listen({ host: "127.0.0.1", port: 0 });
  const address = instance.app.server.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  return { instance, url: `http://127.0.0.1:${address.port}` };
}
beforeAll(async () => {
  const running = await start();
  service = running.instance;
  base = running.url;
});
afterEach(() => {
  for (const socket of sockets) socket.terminate();
  sockets.clear();
});
afterAll(async () => {
  await service.app.close();
});

function upgrade(
  path: string,
  origin: string,
  url = base,
): Promise<{
  socket: WebSocket;
  status: number;
  headers: IncomingHttpHeaders;
}> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url.replace("http:", "ws:") + path, {
      origin,
      handshakeTimeout: 2000,
    });
    sockets.add(socket);
    let headers: IncomingHttpHeaders = {},
      settled = false;
    socket.on("upgrade", (response) => {
      headers = response.headers;
    });
    socket.once("open", () => {
      settled = true;
      resolve({ socket, status: 101, headers });
    });
    socket.once("unexpected-response", (_request, response) => {
      settled = true;
      response.resume();
      const result = {
        socket,
        status: response.statusCode!,
        headers: response.headers,
      };
      response.once("end", () => {
        socket.terminate();
        resolve(result);
      });
    });
    socket.on("error", (error) => {
      if (!settled) reject(error);
    });
  });
}
function message(socket: WebSocket, type: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`No ${type}`)), 2000);
    const handler = (raw: WebSocket.RawData) => {
      const packet = JSON.parse(raw.toString());
      if (packet.type === type) {
        clearTimeout(timeout);
        socket.off("message", handler);
        resolve(packet);
      }
    };
    socket.on("message", handler);
  });
}
function expectCors(headers: Headers | IncomingHttpHeaders, origin: string) {
  const get = (name: string) =>
    headers instanceof Headers ? headers.get(name) : headers[name];
  expect(get("access-control-allow-origin")).toBe(origin);
  expect(get("access-control-allow-credentials")).toBeFalsy();
  expect(String(get("vary"))).toContain("Origin");
}

describe("actual HTTP, preflight, SSE and native WebSocket origin compatibility", () => {
  it.each(originCases)(
    "GET applies the shared policy to $origin",
    async ({ origin, allowed }) => {
      const response = await fetch(base + "/api/v1/diagnostics/ping", {
        headers: { Origin: origin },
      });
      expect(response.status).toBe(allowed ? 200 : 403);
      if (allowed) expectCors(response.headers, origin);
      else
        expect(response.headers.has("access-control-allow-origin")).toBe(false);
      expect(response.headers.get("cross-origin-resource-policy")).toBe(
        "cross-origin",
      );
    },
  );
  it.each(originCases)(
    "OPTIONS requires no credential for $origin",
    async ({ origin, allowed }) => {
      const response = await fetch(base + "/api/v1/sessions/missing/close", {
        method: "OPTIONS",
        headers: {
          Origin: origin,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers":
            "Content-Type, Authorization, X-Request-ID, X-Signal-Bench",
        },
      });
      expect(response.status).toBe(allowed ? 204 : 403);
      if (allowed) {
        expectCors(response.headers, origin);
        expect(response.headers.get("access-control-allow-methods")).toContain(
          "POST",
        );
        expect(
          response.headers.get("access-control-allow-headers")?.toLowerCase(),
        ).toContain("authorization");
      } else
        expect(response.headers.has("access-control-allow-origin")).toBe(false);
    },
  );
  for (const path of ["/ws", "/ws/diagnostics"])
    it.each(originCases)(
      `${path} validates the Origin before an actual handshake: $origin`,
      async ({ origin, allowed }) => {
        const result = await upgrade(path, origin);
        expect(result.status).toBe(allowed ? 101 : 403);
        if (!allowed)
          expect(result.headers["access-control-allow-origin"]).toBeUndefined();
      },
    );
  it.each(originCases)(
    "SSE preserves CORS and public resource headers for $origin",
    async ({ origin, allowed }) => {
      const controller = new AbortController();
      try {
        const response = await fetch(base + "/api/v1/diagnostics/stream", {
          headers: { Origin: origin },
          signal: controller.signal,
        });
        expect(response.status).toBe(allowed ? 200 : 403);
        if (allowed) {
          expectCors(response.headers, origin);
          expect(response.headers.get("content-type")).toBe(
            "text/event-stream",
          );
          expect(response.headers.get("cross-origin-resource-policy")).toBe(
            "cross-origin",
          );
          const part = await response.body!.getReader().read();
          expect(new TextDecoder().decode(part.value)).toContain("serverTime");
        } else
          expect(response.headers.has("access-control-allow-origin")).toBe(
            false,
          );
      } finally {
        controller.abort();
      }
    },
  );
  it("permits null only after explicit enablement, across all transports", async () => {
    const { instance, url } = await start({ ALLOW_NULL_ORIGIN: true });
    const abort = new AbortController();
    try {
      for (const path of ["/api/v1/info", "/api/v1/diagnostics/ping"]) {
        const response = await fetch(url + path, {
          headers: { Origin: "null" },
        });
        expect(response.status).toBe(200);
        expectCors(response.headers, "null");
      }
      const preflight = await fetch(url + "/api/v1/sessions", {
        method: "OPTIONS",
        headers: { Origin: "null", "Access-Control-Request-Method": "POST" },
      });
      expect(preflight.status).toBe(204);
      expectCors(preflight.headers, "null");
      for (const path of ["/ws", "/ws/diagnostics"]) {
        const result = await upgrade(path, "null", url);
        expect(result.status).toBe(101);
        result.socket.terminate();
      }
      const stream = await fetch(url + "/api/v1/diagnostics/stream", {
        headers: { Origin: "null" },
        signal: abort.signal,
      });
      expect(stream.status).toBe(200);
      expectCors(stream.headers, "null");
    } finally {
      abort.abort();
      await instance.app.close();
    }
  });
  it("global wildcard works on HTTP and WS but still requires explicit null opt-in", async () => {
    const { instance, url } = await start({
      CORS_ALLOWED_ORIGINS: "*",
      CORS_ALLOWED_DOMAIN_SUFFIXES: "",
    });
    try {
      const origin = "https://external.example";
      const response = await fetch(url + "/api/v1/diagnostics/ping", {
        headers: { Origin: origin },
      });
      expect(response.status).toBe(200);
      expectCors(response.headers, origin);
      const preflight = await fetch(url + "/api/v1/sessions", {
        method: "OPTIONS",
        headers: { Origin: origin, "Access-Control-Request-Method": "POST" },
      });
      expect(preflight.status).toBe(204);
      expectCors(preflight.headers, origin);
      for (const path of ["/ws", "/ws/diagnostics"]) {
        const result = await upgrade(path, origin, url);
        expect(result.status).toBe(101);
        result.socket.terminate();
      }
      expect(
        (await fetch(url + "/api/v1/info", { headers: { Origin: "null" } }))
          .status,
      ).toBe(403);
    } finally {
      await instance.app.close();
    }
  });
  it("keeps session tokens mandatory and isolates credentials from permitted origins", async () => {
    const headers = {
      "Content-Type": "application/json",
      Origin: playgroundOrigin,
    };
    const response = await fetch(base + "/api/v1/sessions", {
      method: "POST",
      headers,
      body: JSON.stringify({
        gameId: "origin-integration",
        gameName: "Origin integration",
      }),
    });
    expect(response.status).toBe(201);
    expectCors(response.headers, playgroundOrigin);
    const session = (await response.json()).data;
    const denied = await fetch(base + "/api/v1/sessions/" + session.sessionId, {
      headers: { Origin: playgroundOrigin },
    });
    expect(denied.status).toBe(401);
    expectCors(denied.headers, playgroundOrigin);
    const wrong = await fetch(base + "/api/v1/sessions/" + session.sessionId, {
      headers: {
        Origin: playgroundOrigin,
        Authorization: "Bearer wrong-token",
      },
    });
    expect(wrong.status).toBe(401);
    expectCors(wrong.headers, playgroundOrigin);
    const { socket, status } = await upgrade("/ws", playgroundOrigin);
    expect(status).toBe(101);
    const error = message(socket, "auth_error");
    socket.send(
      JSON.stringify({
        type: "auth",
        protocolVersion: "1.0",
        role: "host",
        sessionId: session.sessionId,
        token: "wrong-token-with-32-characters-minimum",
      }),
    );
    expect((await error).code).toBe("UNAUTHORIZED");
    const unauthenticated = await upgrade("/ws", playgroundOrigin);
    const closed = new Promise<number>((resolve) =>
      unauthenticated.socket.once("close", resolve),
    );
    expect(await closed).toBe(4003);
  });
  it("forwards real protocol traffic from a local controller to a Playground host", async () => {
    const request = await fetch(base + "/api/v1/sessions", {
      method: "POST",
      headers: { Origin: playgroundOrigin, "Content-Type": "application/json" },
      body: JSON.stringify({
        gameId: "playground",
        gameName: "Playground integration",
      }),
    });
    const session = (await request.json()).data;
    const host = (await upgrade("/ws", playgroundOrigin)).socket;
    let result = message(host, "auth_ok");
    host.send(
      JSON.stringify({
        type: "auth",
        protocolVersion: "1.0",
        role: "host",
        sessionId: session.sessionId,
        token: session.hostToken,
      }),
    );
    await result;
    const pair = await fetch(base + "/api/v1/controllers/pair", {
      method: "POST",
      headers: {
        Origin: "https://motion-brain.onrender.com",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        pairingCode: session.pairingCode,
        deviceName: "Integration controller",
      }),
    });
    const controller = (await pair.json()).data;
    const phone = (await upgrade("/ws", "https://motion-brain.onrender.com"))
      .socket;
    result = message(phone, "auth_ok");
    phone.send(
      JSON.stringify({
        type: "auth",
        protocolVersion: "1.0",
        role: "controller",
        sessionId: session.sessionId,
        controllerId: controller.controllerId,
        token: controller.controllerToken,
      }),
    );
    await result;
    result = message(host, "motion");
    phone.send(
      JSON.stringify({
        type: "motion",
        version: 1,
        seq: 1,
        timestamp: Date.now(),
        orientation: { x: 0, y: 0, z: 0, w: 1 },
        calibrated: true,
        source: "manual",
      }),
    );
    expect((await result).controllerId).toBe(controller.controllerId);
    result = message(phone, "game_feedback");
    host.send(
      JSON.stringify({ type: "game_feedback", event: "origin-integration" }),
    );
    expect((await result).event).toBe("origin-integration");
  });
  it("retains CORS on validation, not-found, rate-limit and internal errors", async () => {
    const headers = {
      Origin: playgroundOrigin,
      "Content-Type": "application/json",
    };
    const bad = await fetch(base + "/api/v1/sessions", {
      method: "POST",
      headers,
      body: JSON.stringify({ gameId: 4 }),
    });
    expect(bad.status).toBe(400);
    expectCors(bad.headers, playgroundOrigin);
    const missing = await fetch(base + "/api/v1/sessions/missing", {
      headers: { Origin: playgroundOrigin, Authorization: "Bearer token" },
    });
    expect(missing.status).toBe(404);
    expectCors(missing.headers, playgroundOrigin);
    const internal = await fetch(base + "/api/v1/test-error", { headers });
    expect(internal.status).toBe(500);
    expectCors(internal.headers, playgroundOrigin);
    expect(await internal.text()).not.toContain("private-internal-detail");
    await fetch(base + "/api/v1/test-rate", { headers });
    const limited = await fetch(base + "/api/v1/test-rate", { headers });
    expect(limited.status).toBe(429);
    expectCors(limited.headers, playgroundOrigin);
  });
  it("keeps restrictive administrative and sensitive resource headers", async () => {
    for (const path of ["/admin", "/api/v1/admin/overview", "/metrics"]) {
      const response = await fetch(base + path);
      expect(response.headers.get("cross-origin-resource-policy")).toBe(
        "same-origin",
      );
      expect(response.headers.get("cross-origin-opener-policy")).toBe(
        "same-origin",
      );
      if (path !== "/admin") expect(response.status).toBe(401);
    }
  });
});
