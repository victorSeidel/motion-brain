import WebSocket from "ws";
import { performance } from "node:perf_hooks";
const base = process.env.LOAD_BASE_URL ?? "http://localhost:3000",
  count = Number(process.env.LOAD_SESSIONS ?? 5),
  hz = Number(process.env.LOAD_HZ ?? 30),
  duration = Number(process.env.LOAD_SECONDS ?? 10),
  controllers = Number(process.env.LOAD_CONTROLLERS ?? 1);
if (
  count < 1 ||
  count > 100 ||
  hz < 1 ||
  hz > 60 ||
  duration < 1 ||
  duration > 120 ||
  controllers < 1 ||
  controllers > 4
)
  throw new Error(
    "Limits: sessions 1–100, Hz 1–60, seconds 1–120, controllers 1–4",
  );
const sockets: WebSocket[] = [],
  sessions: any[] = [],
  timers: ReturnType<typeof setInterval>[] = [];
let sent = 0,
  received = 0,
  feedback = 0;
const samples: number[] = [];
const starts = new Map<string, number>();
async function post(path: string, body: unknown, token?: string) {
  const res = await fetch(base + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
  });
  const result = await res.json();
  if (!res.ok) throw new Error(JSON.stringify(result));
  return result.data;
}
async function connect(s: any, role: "host" | "controller", controller?: any) {
  return new Promise<WebSocket>((resolve, reject) => {
    let lastFeedback = -Infinity;
    const ws = new WebSocket(s.websocketUrl);
    sockets.push(ws);
    const timeout = setTimeout(
      () => reject(new Error("Authentication timeout")),
      10000,
    );
    ws.on("error", reject);
    ws.on("open", () =>
      ws.send(
        JSON.stringify({
          type: "auth",
          role,
          protocolVersion: "1.0",
          sessionId: s.sessionId,
          controllerId: controller?.controllerId,
          token: controller?.controllerToken ?? s.hostToken,
        }),
      ),
    );
    ws.on("message", (raw) => {
      const p = JSON.parse(raw.toString());
      if (p.type === "auth_error") {
        clearTimeout(timeout);
        reject(new Error(p.message));
      }
      if (p.type === "auth_ok") {
        clearTimeout(timeout);
        resolve(ws);
      }
      if (p.type === "motion") {
        received++;
        const key = `${p.controllerId}:${p.seq}`,
          start = starts.get(key);
        if (start !== undefined) {
          if (samples.length < 100000) samples.push(performance.now() - start);
          starts.delete(key);
        }
        if (performance.now() - lastFeedback > 600) {
          lastFeedback = performance.now();
          ws.send(
            JSON.stringify({ type: "game_feedback", event: "load_echo" }),
          );
        }
      }
      if (p.type === "game_feedback") feedback++;
    });
  });
}
console.log(
  "SYNTHETIC TEST DATA — isolated load sessions, no physical sensor claims.",
);
const started = performance.now();
try {
  for (let i = 0; i < count; i++) {
    const s = await post("/api/v1/sessions", {
      gameId: "synthetic-load-test",
      gameName: "SYNTHETIC TEST DATA",
      maxControllers: controllers,
    });
    sessions.push(s);
    await connect(s, "host");
    for (let j = 0; j < controllers; j++) {
      const c = await post("/api/v1/controllers/pair", {
        pairingCode: s.pairingCode,
        deviceName: "SYNTHETIC LOAD",
        controllerType: "generic-motion",
      });
      const ws = await connect(s, "controller", c);
      let seq = 0;
      timers.push(
        setInterval(() => {
          if (ws.readyState !== 1 || ws.bufferedAmount > 32768) return;
          starts.set(`${c.controllerId}:${seq}`, performance.now());
          if (starts.size > 100000) starts.delete(starts.keys().next().value!);
          ws.send(
            JSON.stringify({
              type: "motion",
              version: 1,
              seq: seq++,
              timestamp: Date.now(),
              orientation: { x: 0, y: 0, z: 0, w: 1 },
              calibrated: false,
              source: "manual",
            }),
          );
          sent++;
        }, 1000 / hz),
      );
    }
  }
  await new Promise((resolve) => setTimeout(resolve, duration * 1000));
  for (const t of timers) clearInterval(t);
  await new Promise((resolve) => setTimeout(resolve, 300));
  samples.sort((a, b) => a - b);
  console.log(
    JSON.stringify(
      {
        sessions: count,
        controllersPerSession: controllers,
        hz,
        elapsedSeconds: (performance.now() - started) / 1000,
        sent,
        received,
        feedback,
        deliveryRatio: sent ? received / sent : null,
        loopbackClientToClientMs: {
          count: samples.length,
          p50: samples[Math.floor(samples.length * 0.5)] ?? null,
          p95: samples[Math.floor(samples.length * 0.95)] ?? null,
          p99: samples[Math.floor(samples.length * 0.99)] ?? null,
        },
        note: "One load-generator process uses a shared monotonic clock. These are measured controller-to-host transport durations under this topology, not physical-device latency.",
      },
      null,
      2,
    ),
  );
} finally {
  for (const t of timers) clearInterval(t);
  for (const s of sessions)
    await post(`/api/v1/sessions/${s.sessionId}/close`, {}, s.hostToken).catch(
      () => {},
    );
  for (const ws of sockets) ws.terminate();
}
