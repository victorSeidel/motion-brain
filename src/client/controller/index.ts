import "./controller.css";
import { api, tabStorage } from "../dashboard/ui.js";
import { Sensors } from "./sensors.js";
import { profiles } from "../../controllers/profiles.js";
import { euler } from "../../motion/math.js";
import { visualizer } from "../dashboard/visualizer.js";
import {
  initialFlow,
  transitionFlow,
  type FlowEvent,
  type Observations,
} from "./flow.js";
import { ControllerView } from "./view.js";

interface Credential {
  sessionId: string;
  controllerId: string;
  controllerToken: string;
  websocketUrl: string;
}
interface WakeLockHandle extends EventTarget {
  release(): Promise<void>;
}
function isCredential(value: unknown): value is Credential {
  return (
    !!value &&
    typeof value === "object" &&
    ["sessionId", "controllerId", "controllerToken", "websocketUrl"].every(
      (key) =>
        typeof (value as Record<string, unknown>)[key] === "string" &&
        !!(value as Record<string, unknown>)[key],
    )
  );
}

export function controller() {
  const view = new ControllerView(document.getElementById("content")!);
  const sensors = new Sensors();
  let flow = initialFlow(),
    credential: Credential | null = null,
    socket: WebSocket | undefined,
    authenticated = false,
    stopped = true,
    disposed = false,
    retries = 0,
    hostConnected: boolean | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined,
    heartbeat: ReturnType<typeof setInterval> | undefined,
    calibrationTimer: ReturnType<typeof setTimeout> | undefined,
    noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let previewAttempted = false;
  let preview: ReturnType<typeof visualizer> | undefined,
    wake: WakeLockHandle | null = null,
    handLeft = false,
    lastPong = 0,
    lastSent = 0,
    lastTimestamp = 0,
    tx = 0,
    measuredRate = 0,
    lastRate = performance.now(),
    permissionStarted = 0;
  const buttons = { primary: false, secondary: false };
  const events: { time: string; message: string }[] = [];
  const input = (id: string) => view.input(id);
  const savedSeq = Number(tabStorage.getItem("motion-brain-seq") ?? 0);
  sensors.seq = Number.isSafeInteger(savedSeq) && savedSeq >= 0 ? savedSeq : 0;
  input("pairCode").value =
    location.pathname.split("/")[2] ??
    tabStorage.getItem("motion-brain-code") ??
    "";
  input("device").value =
    tabStorage.getItem("motion-brain-device") ?? "My phone";

  function log(message: string) {
    events.push({ time: new Date().toLocaleTimeString(), message });
    if (events.length > 20) events.shift();
  }
  function notify(
    text: string,
    tone: "neutral" | "success" | "attention" | "error" = "neutral",
    temporary = false,
  ) {
    clearTimeout(noticeTimer);
    view.notice(text, tone);
    if (temporary) noticeTimer = setTimeout(() => view.notice(""), 4500);
  }
  function sensorIssue() {
    if (!isSecureContext)
      return "Open the secure controller link from your game, then try again. Motion access needs a secure connection.";
    if (!("DeviceOrientationEvent" in window))
      return "This browser can’t detect your phone’s position. Open this link in Safari or Chrome on your phone.";
    const policy =
      (
        document as Document & {
          permissionsPolicy?: { allowsFeature(name: string): boolean };
          featurePolicy?: { allowsFeature(name: string): boolean };
        }
      ).permissionsPolicy ?? (document as any).featurePolicy;
    if (policy && !policy.allowsFeature("gyroscope"))
      return "Your browser is blocking motion access here. Open this link directly in your phone’s browser and try again.";
    return undefined;
  }
  function observations(): Observations {
    const now = performance.now();
    return {
      orientationFresh:
        !!sensors.raw &&
        sensors.counts.orientation > 0 &&
        now - sensors.lastOrientation < 1500,
      hasEvents: !!(sensors.counts.motion + sensors.counts.orientation),
      waitingTooLong:
        permissionStarted > 0 &&
        now - Math.max(permissionStarted, sensors.lastOrientation) > 3500,
      backgrounded: document.hidden,
      sensorIssue: sensorIssue(),
      hostConnected,
    };
  }
  function update() {
    if (disposed) return;
    const observed = observations();
    const current = view.render(flow, observed, {
      code: input("pairCode").value.trim().toUpperCase(),
      device: input("device").value,
    });
    view.preview(observed.orientationFresh, flow.manual);
    if (
      !previewAttempted &&
      (current.screen === "calibration" || current.screen === "ready")
    ) {
      try {
        previewAttempted = true;
        preview = visualizer(view.get("view"), { showGrid: false });
      } catch {
        view.get("view").textContent =
          "Your phone’s movement still works without the 3D preview.";
        log("3D preview unavailable in this browser.");
      }
    }
  }
  function dispatch(event: FlowEvent) {
    flow = transitionFlow(flow, event);
    update();
  }
  function send(packet: unknown) {
    if (
      !authenticated ||
      socket?.readyState !== 1 ||
      socket.bufferedAmount >= 16384
    )
      return false;
    socket.send(JSON.stringify(packet));
    tabStorage.setItem("motion-brain-seq", String(sensors.seq));
    return true;
  }
  function releaseButtons() {
    for (const button of ["primary", "secondary"] as const) {
      if (buttons[button]) send({ type: "button", button, pressed: false });
      buttons[button] = false;
      view.get(button).setAttribute("aria-pressed", "false");
    }
  }
  function endCredential(message: string) {
    stopped = true;
    authenticated = false;
    clearTimeout(reconnectTimer);
    clearInterval(heartbeat);
    clearTimeout(calibrationTimer);
    socket?.close();
    credential = null;
    hostConnected = undefined;
    tabStorage.removeItem("motion-brain-controller");
    releaseButtons();
    dispatch({ type: "DISCONNECTED", message });
  }
  function scheduleReconnect() {
    if (stopped || disposed) return;
    if (retries >= 10) {
      stopped = true;
      dispatch({
        type: "DISCONNECTED",
        message:
          "We couldn’t get back to the game. Connect again using the code on your game screen.",
      });
      return;
    }
    dispatch({ type: "RECONNECT" });
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(
      connect,
      Math.min(15000, 500 * 2 ** retries++) * (0.75 + Math.random() * 0.5),
    );
  }
  function connect() {
    if (stopped || disposed || !credential || (socket && socket.readyState < 2))
      return;
    clearTimeout(reconnectTimer);
    authenticated = false;
    if (flow.connection !== "reconnecting") dispatch({ type: "CONNECT" });
    const saved = credential,
      start = performance.now();
    let ws: WebSocket;
    try {
      ws = socket = new WebSocket(saved.websocketUrl);
    } catch {
      endCredential(
        "The game’s connection link could not be opened. Connect again with its code.",
      );
      return;
    }
    ws.onopen = () => {
      if (socket !== ws || stopped) {
        ws.close();
        return;
      }
      log(
        `Connection opened in ${(performance.now() - start).toFixed(1)} ms; checking credentials.`,
      );
      ws.send(
        JSON.stringify({
          type: "auth",
          protocolVersion: "1.0",
          role: "controller",
          sessionId: saved.sessionId,
          controllerId: saved.controllerId,
          token: saved.controllerToken,
        }),
      );
    };
    ws.onmessage = (event) => {
      if (socket !== ws || disposed) return;
      let packet: any;
      try {
        packet = JSON.parse(event.data);
      } catch {
        log("An unreadable message was ignored.");
        return;
      }
      if (packet.type === "auth_ok") {
        authenticated = true;
        retries = 0;
        lastPong = performance.now();
        clearInterval(heartbeat);
        log("Connected and authenticated.");
        view.notice("");
        dispatch({ type: "CONNECTED" });
        heartbeat = setInterval(() => {
          if (performance.now() - lastPong > 35000) ws.close();
          else send({ type: "ping", timestamp: performance.now() });
        }, 10000);
      } else if (packet.type === "pong") lastPong = performance.now();
      else if (
        packet.type === "auth_error" ||
        packet.type === "session_closed"
      ) {
        log(
          packet.type === "session_closed"
            ? "The session ended."
            : "The connection credential was rejected.",
        );
        endCredential(
          "This game connection has ended. Enter the code shown in your game to connect again.",
        );
      } else if (packet.type === "session_state") {
        if (typeof packet.hostConnected === "boolean")
          hostConnected = packet.hostConnected;
        else if (packet.status === "disconnected") hostConnected = false;
        if (packet.status === "paused")
          dispatch({ type: "PAUSE", paused: true });
        else update();
      } else if (packet.type === "pause" || packet.type === "resume") {
        if (packet.type === "pause") releaseButtons();
        dispatch({ type: "PAUSE", paused: packet.type === "pause" });
        log(packet.type === "pause" ? "Game paused." : "Game resumed.");
      } else if (packet.type === "calibration_reset") {
        sensors.reset();
        dispatch({ type: "RESET_CALIBRATION" });
        view.settings(false);
        notify("Let’s set your starting position again.", "attention");
      } else if (packet.type === "calibration" && packet.requested) {
        dispatch({ type: "RECALIBRATE" });
        view.settings(false);
        notify(
          "Your game asked you to set your starting position again.",
          "attention",
        );
      } else if (
        packet.type === "haptic" &&
        input("vibration").checked &&
        typeof navigator.vibrate === "function"
      ) {
        try {
          navigator.vibrate(packet.pattern ?? packet.duration);
        } catch {
          log("Vibration is unavailable in this browser.");
        }
      } else if (packet.type === "game_feedback")
        notify(
          packet.message ??
            (
              {
                ball_hit: "Nice hit!",
                score: "Score updated.",
                connected: "Your game is connected.",
              } as Record<string, string>
            )[packet.event] ??
            "Your game sent an update.",
          "success",
          true,
        );
      else if (packet.type === "error") {
        log(
          `Controller message rejected: ${typeof packet.code === "string" ? packet.code : "unknown error"}`,
        );
        notify(
          "That action didn’t reach the game. Please try again.",
          "attention",
          true,
        );
      }
    };
    ws.onerror = () => log("Connection error. Waiting for network recovery.");
    ws.onclose = (event) => {
      if (socket !== ws || disposed) return;
      authenticated = false;
      clearInterval(heartbeat);
      releaseButtons();
      log(`Connection closed (${event.code}).`);
      if (stopped) return;
      if ([4001, 4003, 1008].includes(event.code)) {
        endCredential(
          "The game connection has ended. Connect again using the code on your game screen.",
        );
        return;
      }
      scheduleReconnect();
    };
  }

  view.get<HTMLFormElement>("connection-form").onsubmit = (event) => {
    event.preventDefault();
    if (flow.connection === "pairing") return;
    const code = input("pairCode").value.trim().toUpperCase();
    input("pairCode").value = code;
    dispatch({ type: "PAIR" });
    notify("");
    log("Connecting with a game code.");
    void api("/controllers/pair", {
      pairingCode: code,
      deviceName: input("device").value.trim() || "My phone",
      controllerType: input("profile").value,
      protocolVersion: "1.0",
    })
      .then((result) => {
        if (disposed) return;
        if (!isCredential(result)) throw new Error("Invalid pairing response");
        credential = result;
        tabStorage.setItem("motion-brain-controller", JSON.stringify(result));
        tabStorage.setItem("motion-brain-code", code);
        tabStorage.setItem("motion-brain-device", input("device").value);
        stopped = false;
        retries = 0;
        connect();
      })
      .catch(() => {
        if (disposed) return;
        credential = null;
        dispatch({
          type: "PAIR_FAILED",
          message:
            "Check the code on your game screen, then tap Connect to try again.",
        });
        log(
          "Pairing did not succeed. Check the game code or available controller slots.",
        );
      });
  };
  view.get("connection-retry").onclick = () => {
    if (credential) {
      stopped = false;
      retries = 0;
      socket?.close();
      socket = undefined;
      dispatch({ type: "RECONNECT" });
      connect();
    } else {
      flow = { ...initialFlow(), permission: flow.permission };
      dispatch({
        type: "PAIR_FAILED",
        message: "Enter the current code shown in your game.",
      });
    }
  };
  // Both sensor permission APIs must be invoked directly in this original user gesture.
  view.get("permission").onclick = () => {
    const pending = sensors.requestPermission();
    permissionStarted = performance.now();
    dispatch({ type: "REQUEST_PERMISSION" });
    notify("");
    log("Motion permission requested by the player.");
    void pending
      .then((result) => {
        if (disposed) return;
        log(
          `Permission results: motion=${result.motion}, orientation=${result.orientation}.`,
        );
        const granted = result.orientation === "granted";
        dispatch({
          type: "PERMISSION",
          result: granted
            ? "granted"
            : result.orientation === "unsupported"
              ? "unsupported"
              : "denied",
          message: granted
            ? ""
            : result.orientation === "unsupported"
              ? "This browser can’t detect your phone’s position. Open this link in Safari or Chrome on your phone."
              : "Motion access was not enabled. Try again and tap Allow when your phone asks.",
        });
      })
      .catch(() => {
        if (!disposed)
          dispatch({
            type: "PERMISSION",
            result: "denied",
            message:
              "Motion access was not enabled. Try again and tap Allow when your phone asks.",
          });
      });
  };
  view.get("calibrate").onclick = () => {
    try {
      sensors.calibrate();
      send({ type: "calibration", orientation: sensors.neutral });
      dispatch({ type: "CALIBRATING" });
      log("Starting position captured.");
      clearTimeout(calibrationTimer);
      calibrationTimer = setTimeout(() => {
        if (disposed) return;
        dispatch({ type: "CALIBRATED" });
        if (flow.calibrated)
          notify("Calibrated. You’re ready to play.", "success", true);
      }, 250);
    } catch {
      permissionStarted = performance.now() - 4000;
      notify(
        "Move your phone gently so we can find its position, then try again.",
        "attention",
      );
      update();
    }
  };
  view.get("recalibrate").onclick = () => {
    dispatch({ type: "RECALIBRATE" });
    notify("Find a comfortable starting position, then tap Calibrate.");
  };
  view.get("reset").onclick = () => {
    sensors.reset();
    send({ type: "calibration_reset" });
    dispatch({ type: "RESET_CALIBRATION" });
    view.settings(false);
    notify("Let’s choose your starting position again.");
  };
  function setPaused(paused: boolean) {
    if (paused) releaseButtons();
    dispatch({ type: "PAUSE", paused });
    send({ type: paused ? "pause" : "resume" });
  }
  view.get("pause").onclick = () => setPaused(!flow.paused);
  view.get("ready-action").onclick = () => {
    if (flow.manual) {
      input("manualEnabled").checked = false;
      dispatch({ type: "MANUAL", enabled: false });
    } else setPaused(false);
  };
  view.get("open-settings").onclick = () => view.settings(true);
  view.get("close-settings").onclick = () => view.settings(false);
  for (const left of [true, false])
    view.get(left ? "hand-left" : "hand-right").onclick = () => {
      handLeft = left;
      sensors.leftHanded = left;
      view.setHand(left);
    };
  input("sensitivity").oninput = () => {
    sensors.sensitivity = Number(input("sensitivity").value);
    view.get("sensitivity-value").textContent =
      sensors.sensitivity.toFixed(2) + "×";
  };
  input("smooth").oninput = () => {
    sensors.smoothing = Number(input("smooth").value);
  };
  input("deadzone").oninput = () => {
    sensors.deadZone = Number(input("deadzone").value);
  };
  input("profile").onchange = () => {
    const profile = profiles.find((p) => p.id === input("profile").value)!;
    sensors.sensitivity = profile.sensitivity;
    sensors.threshold = profile.gestureThreshold;
    input("sensitivity").value = String(profile.sensitivity);
    input("sensitivity").dispatchEvent(new Event("input"));
    input("hz").value = String(profile.hz);
    view.get("calInstructions").textContent = profile.calibrationInstructions;
  };
  input("profile").dispatchEvent(new Event("change"));
  view.get("wake").onclick = () => {
    const manager = (
      navigator as Navigator & {
        wakeLock?: { request(type: "screen"): Promise<WakeLockHandle> };
      }
    ).wakeLock;
    if (!manager) {
      notify(
        "Keeping the screen awake isn’t supported here. You can still play.",
        "attention",
        true,
      );
      return;
    }
    void manager
      .request("screen")
      .then((handle) => {
        if (disposed) {
          void handle.release();
          return;
        }
        wake = handle;
        notify(
          "Your screen will stay awake while this page is open.",
          "success",
          true,
        );
        handle.addEventListener("release", () => {
          wake = null;
          if (!disposed) log("The screen wake lock was released.");
        });
      })
      .catch(() =>
        notify(
          "Your phone couldn’t keep the screen awake. Try again while this page is visible.",
          "attention",
          true,
        ),
      );
  };
  view.get("fullscreen").onclick = () => {
    if (!document.documentElement.requestFullscreen) {
      notify(
        "Fullscreen isn’t available in this browser. You can still play.",
        "attention",
        true,
      );
      return;
    }
    void document.documentElement
      .requestFullscreen()
      .catch(() =>
        notify(
          "Fullscreen couldn’t open. Please try again.",
          "attention",
          true,
        ),
      );
  };
  view.get("disconnect").onclick = () => {
    const saved = credential;
    releaseButtons();
    endCredential("Connect again whenever you’re ready.");
    sensors.reset();
    flow = {
      ...flow,
      calibrated: false,
      needsCalibration: false,
      manual: false,
    };
    input("manualEnabled").checked = false;
    void wake?.release();
    wake = null;
    if (saved)
      void api(
        `/controllers/${saved.controllerId}/disconnect`,
        {},
        saved.controllerToken,
      ).catch(() =>
        log(
          "The phone disconnected locally. The server will release the connection after its grace period.",
        ),
      );
    notify("");
    update();
  };

  for (const button of ["primary", "secondary"] as const) {
    const node = view.get<HTMLButtonElement>(button);
    const press = () => {
      if (flow.paused || !authenticated) return;
      buttons[button] = true;
      node.setAttribute("aria-pressed", "true");
      send({ type: "button", button, pressed: true });
    };
    const release = () => {
      if (buttons[button]) send({ type: "button", button, pressed: false });
      buttons[button] = false;
      node.setAttribute("aria-pressed", "false");
    };
    node.onpointerdown = (event) => {
      event.preventDefault();
      node.setPointerCapture(event.pointerId);
      press();
    };
    node.onpointerup = release;
    node.onpointercancel = release;
    node.onlostpointercapture = release;
    node.onblur = release;
    node.onkeydown = (event) => {
      if ([" ", "Enter"].includes(event.key) && !event.repeat) {
        event.preventDefault();
        press();
      }
    };
    node.onkeyup = (event) => {
      if ([" ", "Enter"].includes(event.key)) {
        event.preventDefault();
        release();
      }
    };
  }
  input("manualEnabled").onchange = () => {
    dispatch({ type: "MANUAL", enabled: input("manualEnabled").checked });
    log(
      input("manualEnabled").checked
        ? "Manual touch testing enabled; no sensor readings are simulated."
        : "Manual touch testing disabled.",
    );
  };
  function transmit(packet: { type: string; timestamp: number }) {
    if (packet.timestamp <= lastTimestamp) packet.timestamp = lastTimestamp + 1;
    lastTimestamp = packet.timestamp;
    if (send(packet)) tx++;
  }
  function manual() {
    if (!flow.manual || flow.paused || !authenticated) return;
    const orientation = euler(
      Number(input("manualY").value),
      Number(input("manualX").value),
      0,
    );
    transmit({
      type: "motion",
      version: 1,
      seq: sensors.seq++,
      timestamp: Date.now(),
      orientation,
      rawOrientation: null,
      acceleration: null,
      rotationRate: null,
      calibrated: false,
      source: "manual",
    } as Parameters<typeof transmit>[0]);
    preview?.set(orientation);
  }
  input("manualX").oninput = manual;
  input("manualY").oninput = manual;
  const streamTimer = setInterval(() => {
    if (disposed || flow.paused || flow.manual) return;
    const now = performance.now();
    if (now - lastSent < 1000 / Number(input("hz").value)) return;
    lastSent = now;
    sensors.leftHanded = handLeft;
    const packet = sensors.packet(buttons);
    if (!packet) return;
    if (packet.orientation) preview?.set(packet.orientation);
    if (authenticated) transmit(packet);
  }, 10);
  const uiTimer = setInterval(() => {
    if (disposed) return;
    const now = performance.now();
    if (now - lastRate >= 1000) {
      measuredRate = (tx * 1000) / (now - lastRate);
      tx = 0;
      lastRate = now;
    }
    update();
    if (
      view.get<HTMLDetailsElement>("diagnostics").open &&
      view.get<HTMLDetailsElement>("advanced").open
    ) {
      view.get("sensorStatus").textContent = sensors.status();
      view.get("motionCount").textContent = String(sensors.counts.motion);
      view.get("orientCount").textContent = String(sensors.counts.orientation);
      view.get("tx").textContent = measuredRate.toFixed(1) + " / s";
      view.get("connection-details").textContent = JSON.stringify(
        {
          connection: flow.connection,
          authenticated,
          sessionId: credential?.sessionId ?? null,
          controllerId: credential?.controllerId ?? null,
          hostConnected: hostConnected ?? null,
          permission: flow.permission,
          calibrated: flow.calibrated,
          source: flow.manual ? "manual" : "sensor",
          hand: handLeft ? "left" : "right",
        },
        null,
        2,
      );
      view.get("reading").textContent = JSON.stringify(
        {
          rawOrientation: sensors.raw,
          processedOrientation: sensors.processed,
          euler: sensors.angles,
          acceleration: sensors.acceleration,
          accelerationIncludingGravity: sensors.gravity,
          rotationRate: sensors.rotation,
          rawRotationRate: sensors.rawRotation,
          screenAngle: sensors.screenAngle(),
        },
        null,
        2,
      );
      view.get("debug-log").textContent = events
        .map((e) => e.time + " · " + e.message)
        .join("\n");
    }
  }, 150);
  view.get("features").textContent =
    `Vibration: ${typeof navigator.vibrate === "function" ? "available" : "unavailable"} · Screen wake lock: ${"wakeLock" in navigator ? "available" : "unavailable"} · Fullscreen: ${document.fullscreenEnabled ? "available" : "unavailable"}`;
  const visibility = () => {
    if (document.hidden) {
      releaseButtons();
      send({
        type: "controller_status",
        status: "backgrounded",
        sensorCounts: sensors.counts,
      });
    }
    update();
  };
  document.addEventListener("visibilitychange", visibility);
  const dispose = () => {
    if (disposed) return;
    releaseButtons();
    disposed = true;
    stopped = true;
    clearInterval(streamTimer);
    clearInterval(uiTimer);
    clearInterval(heartbeat);
    clearTimeout(reconnectTimer);
    clearTimeout(calibrationTimer);
    clearTimeout(noticeTimer);
    socket?.close();
    sensors.stop();
    preview?.dispose();
    void wake?.release();
    document.removeEventListener("visibilitychange", visibility);
  };
  window.addEventListener("pagehide", dispose, { once: true });
  update();
  try {
    const stored = JSON.parse(
      tabStorage.getItem("motion-brain-controller") ?? "null",
    );
    if (isCredential(stored)) {
      credential = stored;
      stopped = false;
      connect();
    } else tabStorage.removeItem("motion-brain-controller");
  } catch {
    tabStorage.removeItem("motion-brain-controller");
  }
  return dispose;
}
