import { $, action, message, download } from "../dashboard/ui.js";
import { MotionBrainClient } from "../MotionBrainClient.js";
import { visualizer, chart } from "../dashboard/visualizer.js";
import QRCode from "qrcode";
export function testbench() {
  $("content").innerHTML =
    `<div class="page-heading"><div><div class="eyebrow">DEVELOPER TOOLS / LIVE HOST</div><h1>Motion test bench</h1><p>A real session. A real phone. Every packet, visible.</p></div><span class="badge" id="state">No session</span></div><div class="notice" id="notice"></div><div class="workspace"><div class="stack"><section class="panel"><div class="eyebrow">01 / CONNECT A CONTROLLER</div><h2>Bring your phone into the loop.</h2><p>Create a session and scan the QR code with your smartphone camera.</p><div class="actions"><button id="create">Create session ↗</button><button id="close" class="secondary" disabled>Close</button></div><canvas id="qr" class="qr"></canvas><div class="code" id="code">— — —</div><a id="controllerUrl" class="small" target="_blank" rel="noopener"></a><p class="small" id="ids">No active session</p></section><section class="panel"><div class="eyebrow">02 / GAME → PHONE</div><h2>Feedback channel</h2><div class="actions"><button id="feedback" class="secondary">Ball hit</button><button id="haptic" class="secondary">Vibrate 40 ms</button><button id="calibrate" class="secondary">Request calibration</button><button id="reset" class="secondary">Reset calibration</button><button id="pause" class="secondary">Pause</button><button id="resume" class="secondary">Resume</button></div><button id="export" class="secondary">Export sanitized report ↓</button></section><section class="panel"><h2>Measurement notes</h2><p>RTT measures a host ↔ server round trip. Processing is measured by the server. Controller and host clocks are not synchronized; timestamp difference is not measured one-way latency. Packet arrival jitter uses the host's monotonic clock.</p></section></div><div class="stack"><section class="panel"><div class="viewport" id="view"><span class="caption">LIVE PHONE ORIENTATION / WAITING FOR DATA</span></div><div class="stats"><div class="stat"><b id="pps">0</b><small>HOST PACKETS / S</small></div><div class="stat"><b id="rtt">—</b><small>HOST RTT / MS</small></div><div class="stat"><b id="jitter">—</b><small>ARRIVAL JITTER / MS</small></div></div><p class="small" id="timing">Connection establishment: — · Processing: see admin measurements</p></section><section class="panel"><div class="eyebrow">ACCELERATION / M·S⁻² / X Y Z</div><canvas class="chart" id="accel"></canvas><div class="eyebrow">ROTATION RATE / DEGREES·S⁻¹ / ALPHA BETA GAMMA</div><canvas class="chart" id="rotation"></canvas></section><section class="panel"><div class="eyebrow">LATEST RECEIVED JSON / REAL DATA ONLY</div><pre id="packet">No incoming motion. Pair a physical phone and enable sensors.</pre><pre id="events">Host event log</pre></section></div></div>`;
  const client = new MotionBrainClient(location.origin);
  let view: ReturnType<typeof visualizer> | undefined;
  try {
    view = visualizer($("view"));
  } catch {
    message("WebGL unavailable. Packets and charts remain available.");
  }
  const accel = chart($("accel")),
    rotation = chart($("rotation"));
  let packets = 0,
    total = 0,
    last = 0,
    lastPacket: unknown = null;
  const intervals: number[] = [],
    events: any[] = [];
  const rtts: number[] = [];
  function log(p: any) {
    events.push({
      type: p.type,
      controllerId: p.controllerId,
      status: p.status,
      time: Date.now(),
    });
    if (events.length > 30) events.shift();
    $("events").textContent = JSON.stringify(events.slice(-8), null, 2);
  }
  action("create", async () => {
    if (client.session) await client.closeSession();
    const s = await client.createSession({
      gameId: "motion-brain-testbench",
      gameName: "Motion Brain Test Bench",
      protocolVersion: "1.0",
      controllerType: "motion-paddle",
    });
    $("code").textContent = s.pairingCode;
    const link = $("controllerUrl") as HTMLAnchorElement;
    link.href = s.controllerUrl;
    link.textContent = s.controllerUrl;
    $("ids").textContent = `Session: ${s.sessionId}`;
    const qr = $("qr") as HTMLCanvasElement;
    qr.style.display = "block";
    await QRCode.toCanvas(qr, s.controllerUrl, { width: 180, margin: 2 });
    ($("close") as HTMLButtonElement).disabled = false;
    client.connect();
  });
  action("close", async () => {
    await client.closeSession();
    $("state").textContent = "Closed";
    $("code").textContent = "CLOSED";
    $("qr").style.display = "none";
    ($("close") as HTMLButtonElement).disabled = true;
  });
  action("feedback", () => client.sendFeedback("ball_hit", 0.7));
  action("haptic", () =>
    client.send({ type: "haptic", duration: 40, intensity: 0.6 }),
  );
  action("calibrate", () => client.requestCalibration());
  action("reset", () => client.send({ type: "calibration_reset" }));
  action("pause", () => client.send({ type: "pause" }));
  action("resume", () => client.send({ type: "resume" }));
  client.onStatus((p) => {
    log(p);
    if (p.type === "auth_ok") $("state").textContent = "Host connected";
    if (p.type === "disconnected") $("state").textContent = "Disconnected";
    if (p.type === "rtt") {
      $("rtt").textContent = p.rttMs.toFixed(1);
      rtts.push(p.rttMs);
      if (rtts.length > 120) rtts.shift();
    }
    if (p.type === "connection_timing")
      $("timing").textContent =
        `WebSocket establishment: ${p.establishmentMs.toFixed(1)} ms`;
  });
  client.onError((p) => message(p.message ?? p.code ?? "Session ended"));
  client.onControllerConnected((p) => {
    $("state").textContent = "Controller connected";
    $("ids").textContent =
      `Session: ${client.session?.sessionId} · Controller: ${p.controllerId}`;
    log(p);
  });
  client.onControllerDisconnected((p) => {
    $("state").textContent = "Controller disconnected";
    log(p);
  });
  client.onMotion((p) => {
    packets++;
    total++;
    lastPacket = p;
    const now = performance.now();
    if (last) {
      intervals.push(now - last);
      if (intervals.length > 120) intervals.shift();
    }
    last = now;
    if (p.orientation) view?.set(p.orientation);
    accel(
      p.acceleration
        ? [p.acceleration.x, p.acceleration.y, p.acceleration.z]
        : null,
    );
    rotation(
      p.rotationRate &&
        Object.values(p.rotationRate).every((v) => typeof v === "number")
        ? [p.rotationRate.alpha, p.rotationRate.beta, p.rotationRate.gamma]
        : null,
    );
    $("packet").textContent = JSON.stringify(p, null, 2);
    $("view").querySelector(".caption")!.textContent =
      p.source === "manual"
        ? "MANUAL CONTROL — NOT PHYSICAL SENSOR DATA"
        : "LIVE SENSOR ORIENTATION / ACTUAL PHONE EVENTS";
  });
  action("export", () =>
    download("motion-brain-diagnostics.json", {
      exportedAt: new Date().toISOString(),
      sessionId: client.session?.sessionId,
      totalReceived: total,
      hostRttMs: rtts,
      arrivalIntervalsMs: intervals,
      events,
      lastPacket,
      notes:
        "Raw sample export initiated explicitly. No credentials included. One-way latency not measured.",
    }),
  );
  const timer = setInterval(() => {
    $("pps").textContent = String(packets);
    packets = 0;
    if (intervals.length) {
      const mean = intervals.reduce((a, b) => a + b, 0) / intervals.length;
      $("jitter").textContent = Math.sqrt(
        intervals.reduce((a, b) => a + (b - mean) ** 2, 0) / intervals.length,
      ).toFixed(1);
    }
  }, 1000);
  window.addEventListener(
    "pagehide",
    () => {
      clearInterval(timer);
      client.disconnect();
    },
    { once: true },
  );
}
