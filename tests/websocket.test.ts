import { beforeEach, afterEach, it, expect } from "vitest";
import WebSocket from "ws";
import { buildApp } from "../src/server/app.js";
import { loadConfig } from "../src/config/index.js";
let service: Awaited<ReturnType<typeof buildApp>>,
  base: string,
  sockets: WebSocket[] = [];
beforeEach(async () => {
  service = await buildApp(
    loadConfig({
      NODE_ENV: "test",
      DATABASE_PATH: ":memory:",
      LOG_LEVEL: "silent",
      ALLOW_DIAGNOSTIC_ENDPOINTS: true,
      WS_AUTH_TIMEOUT_MS: 150,
      WS_HEARTBEAT_INTERVAL_MS: 500,
      MAX_MOTION_HZ: 60,
    }),
  );
  await service.app.listen({ host: "127.0.0.1", port: 0 });
  const address = service.app.server.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});
afterEach(async () => {
  for (const s of sockets) s.terminate();
  sockets = [];
  await service.app.close();
});
async function post(path: string, body: unknown, token?: string) {
  const r = await fetch(base + "/api/v1" + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
  });
  return { status: r.status, ...(await r.json()) };
}
function wait(ws: WebSocket, type: string, timeout = 1500): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off("message", handler);
      reject(new Error("Timed out waiting for " + type));
    }, timeout);
    const handler = (raw: WebSocket.RawData) => {
      const p = JSON.parse(raw.toString());
      if (p.type === type) {
        clearTimeout(timer);
        ws.off("message", handler);
        resolve(p);
      }
    };
    ws.on("message", handler);
  });
}
async function socket(path = "/ws") {
  const ws = new WebSocket(base.replace("http", "ws") + path);
  sockets.push(ws);
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  return ws;
}
async function auth(ws: WebSocket, s: any, c?: any, role = "host") {
  const result = wait(ws, "auth_ok");
  ws.send(
    JSON.stringify({
      type: "auth",
      protocolVersion: "1.0",
      role: c ? "controller" : role,
      sessionId: s.sessionId,
      token: c?.controllerToken ?? s.hostToken,
      ...(c ? { controllerId: c.controllerId } : {}),
    }),
  );
  return result;
}
async function fixture() {
  const s = (await post("/sessions", { gameId: "test", gameName: "Test game" }))
    .data;
  const host = await socket();
  await auth(host, s);
  const c = (
    await post("/controllers/pair", {
      pairingCode: s.pairingCode,
      deviceName: "Phone",
    })
  ).data;
  const controller = await socket();
  await auth(controller, s, c);
  return { s, c, host, controller };
}
const motion = (seq = 1) => ({
  type: "motion",
  version: 1,
  seq,
  timestamp: Date.now(),
  orientation: { x: 0.1, y: 0, z: 0, w: 1 },
  acceleration: null,
  calibrated: true,
});
it("runs REST creation → two independent WebSockets → motion → feedback → closure", async () => {
  const { s, c, host, controller } = await fixture();
  const incoming = wait(host, "motion");
  controller.send(JSON.stringify(motion()));
  const p = await incoming;
  expect(p.sessionId).toBe(s.sessionId);
  expect(p.controllerId).toBe(c.controllerId);
  expect(p.serverReceiveTimestamp).toBeGreaterThan(0);
  expect(Math.hypot(p.orientation.x, p.orientation.w)).toBeCloseTo(1);
  const feedback = wait(controller, "game_feedback");
  host.send(
    JSON.stringify({
      type: "game_feedback",
      event: "ball_hit",
      intensity: 0.7,
    }),
  );
  expect((await feedback).event).toBe("ball_hit");
  const closed = wait(controller, "session_closed");
  const response = await post(
    `/sessions/${s.sessionId}/close`,
    {},
    s.hostToken,
  );
  expect(response.status).toBe(200);
  await closed;
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(service.gateway.clients.size).toBe(0);
});
it("supports ping/pong and rejects malformed and privileged packets", async () => {
  const { controller } = await fixture();
  let result = wait(controller, "pong");
  controller.send(JSON.stringify({ type: "ping", timestamp: 123 }));
  expect((await result).timestamp).toBe(123);
  result = wait(controller, "error");
  controller.send(JSON.stringify({ type: "haptic", duration: 40 }));
  expect((await result).code).toBe("FORBIDDEN");
  result = wait(controller, "error");
  controller.send("not-json");
  expect((await result).code).toBe("INVALID_MESSAGE");
  result = wait(controller, "error");
  controller.send(JSON.stringify({ ...motion(), sessionId: "spoof" }));
  expect((await result).code).toBe("INVALID_MESSAGE");
});
it("rejects unauthenticated and cross-session clients", async () => {
  const ws = await socket();
  const result = wait(ws, "auth_error");
  ws.send(
    JSON.stringify({
      type: "auth",
      protocolVersion: "1.0",
      role: "host",
      sessionId: "missing",
      token: "x".repeat(32),
    }),
  );
  expect((await result).code).toBe("SESSION_NOT_FOUND");
  const { c } = await fixture();
  const other = (
    await post("/sessions", { gameId: "other", gameName: "Other" })
  ).data;
  const cross = await socket();
  const denied = wait(cross, "auth_error");
  cross.send(
    JSON.stringify({
      type: "auth",
      role: "controller",
      protocolVersion: "1.0",
      sessionId: other.sessionId,
      controllerId: c.controllerId,
      token: c.controllerToken,
    }),
  );
  expect((await denied).code).toBe("UNAUTHORIZED");
});
it("enforces authentication timeout", async () => {
  const ws = await socket();
  const code = await new Promise<number>((resolve) =>
    ws.once("close", resolve),
  );
  expect(code).toBe(4003);
});
it("deduplicates sequences, rejects stale packets, and preserves isolation", async () => {
  const { controller, host } = await fixture();
  const other = (
    await post("/sessions", { gameId: "other", gameName: "Other" })
  ).data;
  const otherHost = await socket();
  await auth(otherHost, other);
  let leaked = 0,
    received = 0;
  otherHost.on("message", (raw) => {
    if (JSON.parse(raw.toString()).type === "motion") leaked++;
  });
  host.on("message", (raw) => {
    if (JSON.parse(raw.toString()).type === "motion") received++;
  });
  const incoming = wait(host, "motion");
  controller.send(JSON.stringify(motion(10)));
  await incoming;
  controller.send(JSON.stringify(motion(10)));
  controller.send(JSON.stringify(motion(9)));
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(received).toBe(1);
  expect(leaked).toBe(0);
  expect(service.metrics.counters.duplicate_packets_total).toBe(1);
  expect(service.metrics.counters.stale_packets_total).toBe(1);
});
it("allows host and controller reconnection without admitting a duplicate host", async () => {
  const { s, c, controller, host } = await fixture();
  const duplicate = await socket();
  const denied = wait(duplicate, "auth_error");
  duplicate.send(
    JSON.stringify({
      type: "auth",
      role: "host",
      protocolVersion: "1.0",
      sessionId: s.sessionId,
      token: s.hostToken,
    }),
  );
  expect((await denied).code).toBe("HOST_CONNECTED");
  const got = wait(host, "motion");
  controller.send(JSON.stringify(motion(2)));
  await got;
  const disconnected = wait(host, "controller_disconnected");
  controller.close();
  await disconnected;
  const again = await socket();
  await auth(again, s, c);
  const next = wait(host, "motion");
  again.send(JSON.stringify(motion(3)));
  expect((await next).seq).toBe(3);
  host.close();
  await new Promise((resolve) => setTimeout(resolve, 30));
  const host2 = await socket();
  expect((await auth(host2, s)).role).toBe("host");
});
it("provides a bounded JSON echo endpoint for Signal Bench", async () => {
  const ws = await socket("/ws/diagnostics");
  const echoed = new Promise<any>((resolve) =>
    ws.once("message", (raw) => resolve(JSON.parse(raw.toString()))),
  );
  ws.send(JSON.stringify({ pitch: 18, yaw: -32, roll: 8 }));
  expect(await echoed).toEqual({ pitch: 18, yaw: -32, roll: 8 });
  const pong = wait(ws, "pong");
  ws.send(JSON.stringify({ type: "ping", timestamp: 10 }));
  expect((await pong).timestamp).toBe(10);
});
it("disconnects clients that exceed the message quota", async () => {
  const { controller } = await fixture();
  const closed = new Promise<number>((resolve) =>
    controller.once("close", resolve),
  );
  for (let i = 0; i < 100; i++)
    controller.send(JSON.stringify({ type: "ping", timestamp: i }));
  expect(await closed).toBe(1008);
});
