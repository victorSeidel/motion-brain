import { describe, it, expect } from "vitest";
import {
  initialFlow,
  transitionFlow,
  deriveFlow,
  type Observations,
} from "../src/client/controller/flow.js";
const observed: Observations = {
  orientationFresh: false,
  hasEvents: false,
  waitingTooLong: false,
  backgrounded: false,
};
describe("guided phone setup", () => {
  it("starts with the connection form and hides it while connecting", () => {
    const initial = initialFlow();
    expect(deriveFlow(initial, observed).screen).toBe("connect");
    expect(
      deriveFlow(transitionFlow(initial, { type: "PAIR" }), observed).screen,
    ).toBe("connection-status");
  });
  it("guides connection, actual motion, calibration and ready in order", () => {
    let state = transitionFlow(initialFlow(), { type: "CONNECTED" });
    expect(deriveFlow(state, observed).step).toBe(2);
    state = transitionFlow(state, { type: "PERMISSION", result: "granted" });
    expect(deriveFlow(state, observed).screen).toBe("sensors");
    const live = { ...observed, orientationFresh: true, hasEvents: true };
    expect(deriveFlow(state, live).screen).toBe("calibration");
    state = transitionFlow(state, { type: "CALIBRATING" });
    expect(deriveFlow(state, live).busy).toBe(true);
    state = transitionFlow(state, { type: "CALIBRATED" });
    expect(deriveFlow(state, live)).toMatchObject({
      screen: "ready",
      badge: "Ready",
      tone: "success",
    });
  });
  it("never marks permission alone or missing orientation as ready", () => {
    const state = {
      ...initialFlow(),
      connection: "connected" as const,
      permission: "granted" as const,
    };
    expect(
      deriveFlow(state, { ...observed, hasEvents: true, waitingTooLong: true }),
    ).toMatchObject({ screen: "sensors", action: "Try sensors again" });
  });
  it("provides a friendly permission recovery action", () => {
    const state = transitionFlow(
      { ...initialFlow(), connection: "connected" },
      {
        type: "PERMISSION",
        result: "denied",
        message: "Please allow movement.",
      },
    );
    expect(deriveFlow(state, observed)).toMatchObject({
      screen: "sensors",
      tone: "error",
      action: "Try again",
    });
  });
  it("does not complete calibration after connection loss", () => {
    let state = transitionFlow(
      { ...initialFlow(), connection: "connected" },
      { type: "CALIBRATING" },
    );
    state = transitionFlow(state, { type: "RECONNECT" });
    state = transitionFlow(state, { type: "CALIBRATED" });
    expect(state.calibrated).toBe(false);
    expect(deriveFlow(state, observed).badge).toBe("Reconnecting");
  });
  it("retains a neutral pose across reconnect, but requires a fresh reading", () => {
    let state = {
      ...initialFlow(),
      connection: "connected" as const,
      permission: "granted" as const,
      calibrated: true,
    };
    state = transitionFlow(transitionFlow(state, { type: "RECONNECT" }), {
      type: "CONNECTED",
    }) as typeof state;
    expect(deriveFlow(state, observed).screen).toBe("sensors");
    expect(
      deriveFlow(state, { ...observed, orientationFresh: true }).badge,
    ).toBe("Ready");
  });
  it("labels manual testing separately from sensor readiness", () => {
    const state = transitionFlow(
      { ...initialFlow(), connection: "connected" },
      { type: "MANUAL", enabled: true },
    );
    expect(deriveFlow(state, observed)).toMatchObject({
      badge: "Manual controls",
      tone: "attention",
      action: "Use phone motion",
    });
  });
  it("returns recalibration to neutral pose guidance", () => {
    const state = transitionFlow(
      {
        ...initialFlow(),
        connection: "connected",
        permission: "granted",
        calibrated: true,
      },
      { type: "RECALIBRATE" },
    );
    expect(
      deriveFlow(state, { ...observed, orientationFresh: true }).screen,
    ).toBe("calibration");
  });
  it("shows pause and host absence without claiming active play", () => {
    const state = {
      ...initialFlow(),
      connection: "connected" as const,
      permission: "granted" as const,
      calibrated: true,
    };
    const live = { ...observed, orientationFresh: true };
    expect(deriveFlow({ ...state, paused: true }, live).action).toBe("Resume");
    expect(deriveFlow(state, { ...live, hostConnected: false }).badge).toBe(
      "Waiting for game",
    );
  });
});
