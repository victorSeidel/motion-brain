import {
  $,
  action,
  api,
  message,
  tabStorage as sessionStorage,
} from "../dashboard/ui.js";
import { Sensors } from "./sensors.js";
import { profiles } from "../../controllers/profiles.js";
import { euler } from "../../motion/math.js";
import { visualizer } from "../dashboard/visualizer.js";
export function controller() {
  $("content").innerHTML =
    `<div class="controller-shell"><div class="page-heading"><div><div class="eyebrow">PHONE / CONTROLLER</div><h1>Your motion, connected.</h1></div><span class="badge" id="state">Not paired</span></div><div class="notice" id="notice"></div><div class="workspace"><section class="panel"><h2>Pair with your game</h2><label for="pairCode">Six character pairing code</label><input id="pairCode" autocomplete="off" autocapitalize="characters" maxlength="6" placeholder="K7M4PX"><label for="device">Device name</label><input id="device" maxlength="80" value="My phone"><label for="profile">Controller profile</label><select id="profile">${profiles.map((p) => `<option value="${p.id}">${p.label}</option>`).join("")}</select><div class="actions"><button id="pair">Connect</button><button id="disconnect" class="secondary">Disconnect</button></div><h2>Sensor access</h2><p id="sensorStatus">Sensor permission required.</p><button id="permission">Enable sensors</button><p id="calInstructions"></p><div class="actions"><button id="calibrate" class="secondary">Calibrate neutral</button><button id="reset" class="secondary">Reset</button></div></section><section class="panel"><div class="viewport" id="view"><span class="caption">ACTUAL ORIENTATION / NO POSITION TRACKING</span></div><div class="stats"><div class="stat"><b id="motionCount">0</b><small>MOTION EVENTS</small></div><div class="stat"><b id="orientCount">0</b><small>ORIENTATION</small></div><div class="stat"><b id="tx">0</b><small>TX / SECOND</small></div></div><pre id="reading">Waiting for physical sensor readings.</pre></section></div><section class="panel" style="margin-top:18px"><div class="grid2"><div><label for="sensitivity">Sensitivity</label><input type="range" id="sensitivity" min="0.25" max="2" step="0.05" value="1"><label for="smooth">Smoothing</label><input type="range" id="smooth" min="0" max="0.9" step="0.05" value="0.25"><label for="deadzone">Orientation dead zone (radians)</label><input type="range" id="deadzone" min="0" max="0.15" step="0.005" value="0.01"></div><div><label for="hz">Streaming rate</label><select id="hz">${[15, 25, 30, 45, 60].map((n) => `<option ${n === 30 ? "selected" : ""}>${n}</option>`).join("")}</select><label for="hand">Handedness</label><select id="hand"><option value="right">Right handed</option><option value="left">Left handed</option></select><label class="check"><input id="vibration" type="checkbox" checked> Allow vibration feedback</label><p id="features" class="small"></p></div></div><div class="control-buttons"><button id="primary">Primary</button><button id="secondary" class="secondary">Secondary</button></div><div class="actions"><button id="pause" class="secondary">Pause</button><button id="wake" class="secondary">Keep screen awake</button><button id="fullscreen" class="secondary">Fullscreen</button></div><details class="manual"><summary>Manual touchscreen controls — not sensor readings</summary><p>MANUAL CONTROL: separate input; enable explicitly to test without sensors.</p><label class="check"><input type="checkbox" id="manualEnabled"> Enable manual controls</label><label for="manualX">Manual pitch</label><input id="manualX" type="range" min="-90" max="90" value="0"><label for="manualY">Manual yaw</label><input id="manualY" type="range" min="-90" max="90" value="0"></details></section><p class="privacy">Motion samples go to your paired game and are not stored by default. Swing direction and intensity are estimates. Physical 3D position is unknown.</p></div>`;
  const sensors = new Sensors();
  try {
    sensors.seq = Number(sessionStorage.getItem("motion-brain-seq") ?? 0);
  } catch {
    /* optional tab storage unavailable */
  }
  let view: ReturnType<typeof visualizer> | undefined;
  try {
    view = visualizer($("view"));
  } catch {
    message("3D preview unavailable. Sensor streaming can still work.");
  }
  let credential: any = null,
    socket: WebSocket | undefined,
    stopped = true,
    retries = 0,
    retryTimer: ReturnType<typeof setTimeout> | undefined,
    paused = false,
    tx = 0,
    lastTx = performance.now(),
    sent = 0,
    heartbeat: ReturnType<typeof setInterval> | undefined,
    lastPong = 0,
    wake: any = null,
    lastTimestamp = 0;
  const buttons = { primary: false, secondary: false };
  const input = (id: string) => $(id) as HTMLInputElement;
  input("pairCode").value = location.pathname.split("/")[2] ?? "";
  const send = (p: unknown) => {
    if (socket?.readyState === 1 && socket.bufferedAmount < 16384) {
      socket.send(JSON.stringify(p));
      try {
        sessionStorage.setItem("motion-brain-seq", String(sensors.seq));
      } catch {
        /* streaming remains available without storage */
      }
      return true;
    }
    return false;
  };
  const state = (s: string) => {
    $("state").textContent = s;
  };
  function connect() {
    if (stopped || !credential) return;
    if (retries >= 10) {
      state("Reconnect expired");
      message("Reconnect limit reached. Pair again.");
      return;
    }
    state("Connecting");
    const start = performance.now(),
      ws = (socket = new WebSocket(credential.websocketUrl));
    ws.onopen = () => {
      message(
        `WebSocket established in ${(performance.now() - start).toFixed(1)} ms. Authenticating…`,
      );
      send({
        type: "auth",
        protocolVersion: "1.0",
        role: "controller",
        sessionId: credential.sessionId,
        controllerId: credential.controllerId,
        token: credential.controllerToken,
      });
    };
    ws.onmessage = (e) => {
      let p: any;
      try {
        p = JSON.parse(e.data);
      } catch {
        return;
      }
      if (p.type === "auth_ok") {
        state("Connected");
        retries = 0;
        lastPong = performance.now();
        message("Connected. Enable sensors, then calibrate your neutral pose.");
        clearInterval(heartbeat);
        heartbeat = setInterval(() => {
          if (performance.now() - lastPong > 35000) ws.close();
          else send({ type: "ping", timestamp: performance.now() });
        }, 10000);
      }
      if (p.type === "pong") lastPong = performance.now();
      if (p.type === "session_state" && p.status === "paused") {
        paused = true;
        $("pause").textContent = "Resume";
      }
      if (p.type === "auth_error" || p.type === "session_closed") {
        stopped = true;
        sessionStorage.removeItem("motion-brain-controller");
        message(p.message ?? "Session ended. Pair again.");
      }
      if (
        p.type === "haptic" &&
        input("vibration").checked &&
        "vibrate" in navigator
      ) {
        navigator.vibrate(p.pattern ?? p.duration);
      }
      if (p.type === "game_feedback") message(p.message ?? `Game: ${p.event}`);
      if (p.type === "calibration_reset") {
        sensors.reset();
        message("Game reset calibration.");
      }
      if (p.type === "calibration" && p.requested) {
        message(
          "Game requested calibration. Hold your neutral pose and tap Calibrate.",
        );
      }
      if (p.type === "pause" || p.type === "resume") {
        paused = p.type === "pause";
        $("pause").textContent = paused ? "Resume" : "Pause";
      }
    };
    ws.onerror = () =>
      message("Connection failed. Check network and session status.");
    ws.onclose = (e) => {
      if (socket !== ws) return;
      clearInterval(heartbeat);
      state("Disconnected");
      if ([4001, 4003, 1008].includes(e.code)) {
        stopped = true;
        sessionStorage.removeItem("motion-brain-controller");
      }
      if (!stopped) {
        state("Reconnecting");
        retryTimer = setTimeout(
          connect,
          Math.min(15000, 500 * 2 ** retries++) * (0.75 + Math.random() * 0.5),
        );
      }
    };
  }
  action("pair", async () => {
    if (socket && socket.readyState < 2)
      throw new Error("Disconnect before pairing another controller.");
    credential = await api("/controllers/pair", {
      pairingCode: input("pairCode").value.trim().toUpperCase(),
      deviceName: input("device").value,
      controllerType: input("profile").value,
      protocolVersion: "1.0",
    });
    sessionStorage.setItem(
      "motion-brain-controller",
      JSON.stringify(credential),
    );
    stopped = false;
    retries = 0;
    connect();
  });
  action("disconnect", async () => {
    stopped = true;
    clearTimeout(retryTimer);
    clearInterval(heartbeat);
    if (credential)
      await api(
        `/controllers/${credential.controllerId}/disconnect`,
        {},
        credential.controllerToken,
      );
    socket?.close();
    credential = null;
    sessionStorage.removeItem("motion-brain-controller");
    state("Disconnected");
    await wake?.release();
  });
  // Invoke permission requests before the first asynchronous boundary of the user gesture.
  $("permission").onclick = () => {
    const result = sensors.requestPermission();
    void result
      .then((p) =>
        message(
          `Motion permission: ${p.motion}. Orientation permission: ${p.orientation}. Waiting for actual events.`,
        ),
      )
      .catch(() =>
        message("Sensor permission denied. Check browser settings."),
      );
  };
  action("calibrate", () => {
    sensors.calibrate();
    send({ type: "calibration", orientation: sensors.neutral });
    message("Neutral pose captured.");
  });
  action("reset", () => {
    sensors.reset();
    send({ type: "calibration_reset" });
  });
  action("pause", () => {
    paused = !paused;
    $("pause").textContent = paused ? "Resume" : "Pause";
    send({ type: paused ? "pause" : "resume" });
  });
  action("wake", async () => {
    if (!("wakeLock" in navigator))
      throw new Error("Screen wake lock is unsupported.");
    wake = await (navigator as any).wakeLock.request("screen");
    message("Screen wake lock active while this page is visible.");
    wake.addEventListener("release", () =>
      message(
        "Screen wake lock released. Tap Keep screen awake to request it again.",
      ),
    );
  });
  action("fullscreen", async () => {
    if (!document.documentElement.requestFullscreen)
      throw new Error("Fullscreen unsupported.");
    await document.documentElement.requestFullscreen();
  });
  $("features").textContent =
    `Vibration: ${"vibrate" in navigator ? "available" : "unsupported"} · Wake lock: ${"wakeLock" in navigator ? "available" : "unsupported"} · Fullscreen: ${document.fullscreenEnabled ? "available" : "unsupported"}`;
  input("profile").onchange = () => {
    const p = profiles.find((x) => x.id === input("profile").value)!;
    sensors.sensitivity = p.sensitivity;
    sensors.threshold = p.gestureThreshold;
    input("sensitivity").value = String(p.sensitivity);
    input("hz").value = String(p.hz);
    $("calInstructions").textContent = p.calibrationInstructions;
  };
  input("profile").dispatchEvent(new Event("change"));
  for (const b of ["primary", "secondary"] as const) {
    $(b).onpointerdown = (e) => {
      e.preventDefault();
      $(b).setPointerCapture(e.pointerId);
      buttons[b] = true;
      send({ type: "button", button: b, pressed: true });
    };
    const release = () => {
      buttons[b] = false;
      send({ type: "button", button: b, pressed: false });
    };
    $(b).onpointerup = release;
    $(b).onpointercancel = release;
  }
  const manual = () => {
    if (!input("manualEnabled").checked) return;
    const q = euler(
      Number(input("manualY").value),
      Number(input("manualX").value),
      0,
    );
    send({
      type: "motion",
      version: 1,
      seq: sensors.seq++,
      timestamp: Date.now(),
      orientation: q,
      rawOrientation: null,
      acceleration: null,
      rotationRate: null,
      calibrated: false,
      source: "manual",
    });
    view?.set(q);
    message(
      "MANUAL CONTROL — not physical sensor data. Disable manual mode to resume actual sensor streaming.",
    );
  };
  input("manualX").oninput = manual;
  input("manualY").oninput = manual;
  const timer = setInterval(() => {
    sensors.sensitivity = Number(input("sensitivity").value);
    sensors.smoothing = Number(input("smooth").value);
    sensors.deadZone = Number(input("deadzone").value);
    sensors.leftHanded = input("hand").value === "left";
    $("sensorStatus").textContent = sensors.status();
    $("motionCount").textContent = String(sensors.counts.motion);
    $("orientCount").textContent = String(sensors.counts.orientation);
    const now = performance.now();
    if (now - lastTx >= 1000) {
      $("tx").textContent = String(tx);
      tx = 0;
      lastTx = now;
    }
    if (
      paused ||
      input("manualEnabled").checked ||
      now - sent < 1000 / Number(input("hz").value)
    )
      return;
    sent = now;
    const packet = sensors.packet(buttons);
    if (!packet) return;
    if (packet.timestamp <= lastTimestamp) packet.timestamp = lastTimestamp + 1;
    lastTimestamp = packet.timestamp;
    if (packet.orientation) view?.set(packet.orientation);
    $("reading").textContent = JSON.stringify(
      {
        orientation: packet.orientation,
        acceleration: packet.acceleration,
        rotationRate: packet.rotationRate,
        calibrated: packet.calibrated,
      },
      null,
      2,
    );
    if (send(packet)) tx++;
  }, 10);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden)
      send({
        type: "controller_status",
        status: "backgrounded",
        sensorCounts: sensors.counts,
      });
  });
  window.addEventListener(
    "pagehide",
    () => {
      clearInterval(timer);
      clearInterval(heartbeat);
      clearTimeout(retryTimer);
      stopped = true;
      socket?.close();
      sensors.stop();
      void wake?.release();
    },
    { once: true },
  );
  try {
    const stored = sessionStorage.getItem("motion-brain-controller");
    if (stored) {
      credential = JSON.parse(stored);
      stopped = false;
      connect();
    }
  } catch {
    sessionStorage.removeItem("motion-brain-controller");
  }
  if (input("pairCode").value && !credential)
    message("Pairing code loaded. Tap Connect to join this session.");
}
