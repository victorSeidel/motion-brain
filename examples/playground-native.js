/* Copy into your game's module/script; no imports or external scripts.
   This helper intentionally keeps the host token inside its closure.
   Provide the real configured HTTPS base and your own rendering callbacks. */
async function createMotionBrainHost(baseUrl, { onMotion, onStatus, onError }) {
  const base = baseUrl.replace(/\/$/, "");
  let session,
    socket,
    stopped = false,
    retries = 0,
    timer,
    heartbeat,
    lastPong = 0;
  const emitError = (error) =>
    onError?.(
      error instanceof Error
        ? error
        : new Error(error.message || error.code || "Motion Brain error"),
    );
  async function request(path, body, token) {
    const response = await fetch(base + "/api/v1" + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error("Motion Brain returned an invalid response");
    }
    if (!response.ok)
      throw new Error(result.error?.message || "Motion Brain request failed");
    return result.data;
  }
  session = await request("/sessions", {
    gameId: "motion-pong",
    gameName: "Motion Pong 3D",
    protocolVersion: "1.0",
    maxControllers: 1,
  });
  function send(packet) {
    if (socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount > 32768)
      return false;
    socket.send(JSON.stringify(packet));
    return true;
  }
  function connect() {
    if (stopped) return;
    if (retries >= 10 || Date.now() >= Date.parse(session.expiresAt)) {
      stopped = true;
      emitError(
        new Error(
          "Session expired or reconnection limit reached. Create a new session.",
        ),
      );
      return;
    }
    try {
      socket = new WebSocket(session.websocketUrl);
    } catch (error) {
      stopped = true;
      emitError(error);
      return;
    }
    socket.addEventListener("open", () =>
      send({
        type: "auth",
        protocolVersion: "1.0",
        role: "host",
        sessionId: session.sessionId,
        token: session.hostToken,
      }),
    );
    socket.addEventListener("message", ({ data }) => {
      let p;
      try {
        p = JSON.parse(data);
      } catch {
        emitError(new Error("Invalid server JSON"));
        return;
      }
      if (p.type === "auth_ok") {
        retries = 0;
        lastPong = performance.now();
        clearInterval(heartbeat);
        heartbeat = setInterval(() => {
          if (performance.now() - lastPong > 35000) socket.close();
          else send({ type: "ping", timestamp: performance.now() });
        }, 10000);
      }
      if (p.type === "pong") {
        lastPong = performance.now();
        onStatus?.({ type: "rtt", rttMs: performance.now() - p.timestamp });
      }
      if (p.type === "motion") onMotion?.(p);
      else onStatus?.(p);
      if (p.type === "auth_error" || p.type === "session_closed") {
        stopped = true;
        clearInterval(heartbeat);
        emitError(p);
      }
    });
    socket.addEventListener("error", () =>
      emitError(new Error("WebSocket network error")),
    );
    socket.addEventListener("close", ({ code }) => {
      clearInterval(heartbeat);
      onStatus?.({ type: "disconnected", code });
      if ([4001, 4003, 1008].includes(code)) stopped = true;
      if (!stopped)
        timer = setTimeout(
          connect,
          Math.min(15000, 500 * 2 ** retries++) * (0.75 + Math.random() * 0.5),
        );
    });
  }
  connect();
  return {
    sessionId: session.sessionId,
    pairingCode: session.pairingCode,
    controllerUrl: session.controllerUrl,
    sendFeedback(event, intensity = 0.5) {
      return send({ type: "game_feedback", event, intensity });
    },
    requestCalibration() {
      return send({ type: "calibration", requested: true });
    },
    disconnect() {
      stopped = true;
      clearTimeout(timer);
      clearInterval(heartbeat);
      socket?.close(1000, "Game disconnected");
    },
    async closeSession() {
      this.disconnect();
      await request(
        "/sessions/" + session.sessionId + "/close",
        {},
        session.hostToken,
      );
      session.hostToken = "";
    },
  };
}
/* Usage in an async game initializer:
const host = await createMotionBrainHost('https://YOUR_HOST', {
  onMotion: packet => { if (packet.orientation) updateGamePaddle(packet.orientation); },
  onStatus: status => updateConnectionDisplay(status),
  onError: error => showError(error.message)
});
// Display host.pairingCode and a QR encoding host.controllerUrl.
// On explicit game end: await host.closeSession();
// On refresh/unmount: host.disconnect(); Session expires if it cannot be closed.
*/
