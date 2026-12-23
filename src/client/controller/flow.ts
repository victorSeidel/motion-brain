export type ConnectionState =
  | "idle"
  | "pairing"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected"
  | "failed";
export type PermissionState =
  "idle" | "requesting" | "granted" | "denied" | "unsupported";
export type Step = 1 | 2 | 3 | 4;
export type Tone = "neutral" | "success" | "attention" | "error";
export interface FlowState {
  connection: ConnectionState;
  permission: PermissionState;
  calibrated: boolean;
  needsCalibration: boolean;
  calibrating: boolean;
  paused: boolean;
  manual: boolean;
  error: string;
}
export const initialFlow = (): FlowState => ({
  connection: "idle",
  permission: "idle",
  calibrated: false,
  needsCalibration: false,
  calibrating: false,
  paused: false,
  manual: false,
  error: "",
});
export type FlowEvent =
  | { type: "PAIR" }
  | { type: "CONNECT" }
  | { type: "CONNECTED" }
  | { type: "PAIR_FAILED"; message: string }
  | { type: "RECONNECT" }
  | { type: "DISCONNECTED"; message?: string }
  | { type: "REQUEST_PERMISSION" }
  | {
      type: "PERMISSION";
      result: "granted" | "denied" | "unsupported";
      message?: string;
    }
  | { type: "CALIBRATING" }
  | { type: "CALIBRATED" }
  | { type: "RECALIBRATE" }
  | { type: "RESET_CALIBRATION" }
  | { type: "PAUSE"; paused: boolean }
  | { type: "MANUAL"; enabled: boolean };
export function transitionFlow(state: FlowState, event: FlowEvent): FlowState {
  switch (event.type) {
    case "PAIR":
      return { ...state, connection: "pairing", error: "" };
    case "CONNECT":
      return { ...state, connection: "connecting", error: "" };
    case "CONNECTED":
      return { ...state, connection: "connected", error: "" };
    case "PAIR_FAILED":
      return {
        ...state,
        connection: "failed",
        calibrating: false,
        error: event.message,
      };
    case "RECONNECT":
      return {
        ...state,
        connection: "reconnecting",
        calibrating: false,
        error: "",
      };
    case "DISCONNECTED":
      return {
        ...state,
        connection: "disconnected",
        calibrating: false,
        error: event.message ?? "",
      };
    case "REQUEST_PERMISSION":
      return { ...state, permission: "requesting", error: "" };
    case "PERMISSION":
      return { ...state, permission: event.result, error: event.message ?? "" };
    case "CALIBRATING":
      return state.connection === "connected"
        ? { ...state, calibrating: true, error: "" }
        : state;
    case "CALIBRATED":
      return state.calibrating && state.connection === "connected"
        ? {
            ...state,
            calibrating: false,
            calibrated: true,
            needsCalibration: false,
            error: "",
          }
        : state;
    case "RECALIBRATE":
      return {
        ...state,
        needsCalibration: true,
        calibrating: false,
        error: "",
      };
    case "RESET_CALIBRATION":
      return {
        ...state,
        calibrated: false,
        needsCalibration: true,
        calibrating: false,
        error: "",
      };
    case "PAUSE":
      return { ...state, paused: event.paused };
    case "MANUAL":
      return { ...state, manual: event.enabled };
  }
}
export interface Observations {
  orientationFresh: boolean;
  hasEvents: boolean;
  waitingTooLong: boolean;
  backgrounded: boolean;
  sensorIssue?: string;
  hostConnected?: boolean;
}
export interface FlowView {
  screen: "connect" | "connection-status" | "sensors" | "calibration" | "ready";
  step: Step;
  tone: Tone;
  badge: string;
  title: string;
  description: string;
  action: string;
  busy?: boolean;
}
export function deriveFlow(state: FlowState, o: Observations): FlowView {
  const base = { step: 1 as Step, tone: "neutral" as Tone, action: "" };
  if (state.connection === "idle" || state.connection === "failed")
    return {
      ...base,
      screen: "connect",
      tone: state.connection === "failed" ? "error" : "neutral",
      badge:
        state.connection === "failed" ? "Try again" : "Let’s get connected",
      title:
        state.connection === "failed"
          ? "Let’s try that again"
          : "Connect your phone",
      description:
        state.connection === "failed"
          ? state.error
          : "Use your phone as the game controller.",
      action: "Connect",
    };
  if (state.connection !== "connected") {
    if (state.connection === "disconnected")
      return {
        ...base,
        screen: "connection-status",
        tone: "attention",
        badge: "Disconnected",
        title: "You’re disconnected",
        description: state.error || "Connect again when you’re ready to play.",
        action: "Connect again",
      };
    const retry = state.connection === "reconnecting";
    return {
      ...base,
      screen: "connection-status",
      tone: retry ? "attention" : "neutral",
      badge: retry ? "Reconnecting" : "Connecting",
      title: retry ? "Getting you back in the game" : "Connecting your phone…",
      description: retry
        ? "Keep this page open. We’ll try to reconnect automatically."
        : "This should only take a moment.",
      action: retry ? "Try now" : "",
      busy: true,
    };
  }
  if (state.manual)
    return {
      ...base,
      screen: "ready",
      step: 4,
      tone: "attention",
      badge: state.paused ? "Paused" : "Manual controls",
      title: "Touch controls are on",
      description:
        "This is a manual test, not movement from your phone. Find the touch controls in Advanced settings.",
      action: "Use phone motion",
    };
  if (o.backgrounded && state.calibrated)
    return {
      ...base,
      screen: "ready",
      step: 4,
      tone: "attention",
      badge: "Paused",
      title: "Keep this page open",
      description: "Phone movement will resume when you return to this page.",
      action: "",
    };
  if (
    state.paused &&
    state.calibrated &&
    !state.needsCalibration &&
    !state.calibrating
  )
    return {
      ...base,
      screen: "ready",
      step: 4,
      tone: "attention",
      badge: "Paused",
      title: "Take your time",
      description: "Your controller is paused. Resume when you’re ready.",
      action: "Resume",
    };
  if (o.sensorIssue || state.permission !== "granted") {
    const failed =
      !!o.sensorIssue ||
      state.permission === "denied" ||
      state.permission === "unsupported";
    return {
      ...base,
      screen: "sensors",
      step: 2,
      tone: failed ? "error" : "neutral",
      badge: failed ? "Motion access needed" : "Connected",
      title: failed ? "Let’s enable phone movement" : "Enable motion sensors",
      description:
        o.sensorIssue ||
        state.error ||
        "Your phone needs motion access so it can act as a controller.",
      action:
        state.permission === "requesting"
          ? "Waiting for permission…"
          : failed
            ? "Try again"
            : "Enable sensors",
      busy: state.permission === "requesting",
    };
  }
  if (!o.orientationFresh)
    return {
      ...base,
      screen: "sensors",
      step: 2,
      tone: "attention",
      badge: "Waiting for movement",
      title: o.waitingTooLong
        ? "Still waiting for your phone"
        : "Motion access enabled",
      description: o.waitingTooLong
        ? "Move your phone gently and keep this page open. If nothing changes, try enabling sensors again."
        : "Move your phone gently. We’ll continue as soon as its position is detected.",
      action: o.waitingTooLong ? "Try sensors again" : "",
      busy: !o.waitingTooLong,
    };
  if (!state.calibrated || state.needsCalibration || state.calibrating)
    return {
      ...base,
      screen: "calibration",
      step: 3,
      tone: "neutral",
      badge: state.calibrating
        ? "Setting your starting position"
        : "Sensors ready",
      title: state.calibrating
        ? "Hold steady…"
        : "Hold your phone in a neutral position",
      description:
        "Hold it the way you would hold the paddle, keep it still, then tap Calibrate.",
      action: state.calibrating ? "Calibrating…" : "Calibrate",
      busy: state.calibrating,
    };
  if (state.paused)
    return {
      ...base,
      screen: "ready",
      step: 4,
      tone: "attention",
      badge: "Paused",
      title: "Take your time",
      description: "Your controller is paused. Resume when you’re ready.",
      action: "Resume",
    };
  if (o.hostConnected === false)
    return {
      ...base,
      screen: "ready",
      step: 4,
      tone: "attention",
      badge: "Waiting for game",
      title: "Your phone is ready",
      description:
        "Open the game on your other screen. Your phone will connect to it automatically.",
      action: "",
    };
  return {
    ...base,
    screen: "ready",
    step: 4,
    tone: "success",
    badge: "Ready",
    title: "You’re ready to play",
    description: "Your phone is connected and ready to use. Start moving!",
    action: "",
  };
}
