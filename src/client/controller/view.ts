import { ControllerShell } from "./components.js";
import {
  deriveFlow,
  type FlowState,
  type Observations,
  type Tone,
} from "./flow.js";

export class ControllerView {
  private settingsOpen = false;
  private lastScreen = "";
  private lastView = "";
  constructor(private root: HTMLElement) {
    root.innerHTML = ControllerShell();
    document.body.classList.add("controller-page");
  }
  get<T extends HTMLElement = HTMLElement>(id: string): T {
    const element = this.root.querySelector<T>("#" + id);
    if (!element) throw new Error(`Missing controller element: ${id}`);
    return element;
  }
  input(id: string) {
    return this.get<HTMLInputElement>(id);
  }
  private show(id: string, visible: boolean) {
    this.get(id).hidden = !visible;
  }
  private text(id: string, text: string) {
    const element = this.get(id);
    if (element.textContent !== text) element.textContent = text;
  }
  notice(text: string, tone: Tone = "neutral") {
    const node = this.get("notice");
    node.hidden = !text;
    node.dataset.tone = tone;
    node.setAttribute("role", tone === "error" ? "alert" : "status");
    node.textContent = text;
  }
  setHand(left: boolean) {
    for (const hand of ["left", "right"])
      this.get("hand-" + hand).setAttribute(
        "aria-pressed",
        String((hand === "left") === left),
      );
  }
  settings(open: boolean) {
    this.settingsOpen = open;
    this.get("settings-panel").hidden = !open;
    this.get("guided-experience").hidden = open;
    this.get("controller-wizard").classList.toggle("settings-visible", open);
    if (open) {
      this.get("settings-title").focus({ preventScroll: true });
      this.get("settings-panel").scrollIntoView({
        block: "start",
        behavior: "auto",
      });
    } else {
      this.get("open-settings").focus({ preventScroll: true });
      this.get("guided-experience").scrollIntoView({
        block: "start",
        behavior: "auto",
      });
    }
    this.lastView = "";
  }
  render(
    state: FlowState,
    observations: Observations,
    summary: { code: string; device: string },
  ) {
    const view = deriveFlow(state, observations);
    if (this.settingsOpen && state.connection !== "connected")
      this.settings(false);
    const key = JSON.stringify([
      view,
      this.settingsOpen,
      state.paused,
      state.manual,
      summary,
      state.connection,
      observations.hostConnected,
    ]);
    if (key === this.lastView) return view;
    this.lastView = key;
    this.get("play-card").dataset.screen = view.screen;
    this.get("controller-wizard").dataset.tone = view.tone;
    this.show("connection-card", view.screen === "connect");
    this.show("connection-state-card", view.screen === "connection-status");
    this.show("sensor-step", view.screen === "sensors");
    this.show(
      "play-card",
      view.screen === "calibration" || view.screen === "ready",
    );
    this.show("calibration-step", view.screen === "calibration");
    this.show("calibration-actions", view.screen === "calibration");
    this.show("ready-step", view.screen === "ready");
    this.show(
      "ready-secondary-actions",
      view.screen === "ready" && !state.manual,
    );
    this.show("game-buttons", view.screen === "ready" && !state.paused);
    this.show("open-settings", state.connection === "connected");
    this.show(
      "connection-summary",
      !["idle", "failed", "pairing"].includes(state.connection),
    );
    this.text("state", view.badge);
    this.text(
      "connection-label",
      state.connection === "connected"
        ? observations.hostConnected === false
          ? "Waiting for your game"
          : "Connected to game"
        : state.connection === "reconnecting"
          ? "Reconnecting to game"
          : "Phone connection",
    );
    this.text(
      "connection-summary-detail",
      [summary.device, summary.code].filter(Boolean).join(" · "),
    );
    this.get("connection-summary").dataset.connected = String(
      state.connection === "connected",
    );
    this.get<HTMLButtonElement>("profile").disabled =
      state.connection === "pairing";
    for (const item of this.root.querySelectorAll<HTMLElement>(
      "[data-progress]",
    )) {
      const index = Number(item.dataset.progress);
      item.classList.toggle("is-current", index === view.step);
      item.classList.toggle("is-complete", index < view.step);
      if (index === view.step) item.setAttribute("aria-current", "step");
      else item.removeAttribute("aria-current");
    }
    if (view.screen === "connect") {
      this.text("connect-title", view.title);
      this.text("connect-description", view.description);
      this.get("connection-card").dataset.failed = String(
        state.connection === "failed",
      );
    } else if (view.screen === "connection-status") {
      this.text("connection-state-title", view.title);
      this.text("connection-state-description", view.description);
      this.show("connection-spinner", !!view.busy);
      this.show("connection-retry", !!view.action);
      this.text("connection-retry", view.action);
    } else if (view.screen === "sensors") {
      this.text("sensor-title", view.title);
      this.text("sensor-description", view.description);
      this.text("permission", view.action);
      this.show("permission", !!view.action);
      this.get<HTMLButtonElement>("permission").disabled =
        state.permission === "requesting";
      this.show(
        "sensor-waiting",
        state.permission === "granted" &&
          !observations.orientationFresh &&
          !observations.sensorIssue,
      );
      this.show("permission-hint", state.permission !== "granted");
    } else if (view.screen === "calibration") {
      this.text("calibration-title", view.title);
      this.text("calibration-description", view.description);
      this.text("calibrate", view.action);
      this.get<HTMLButtonElement>("calibrate").disabled = !!view.busy;
    } else {
      this.text("ready-title", view.title);
      this.text("ready-description", view.description);
      this.show("ready-action", !!view.action);
      this.text("ready-action", view.action);
      this.show("ready-check", view.tone === "success");
      this.text("pause", state.paused ? "Resume" : "Pause");
    }
    const heading = (
      {
        connect: "connect-title",
        "connection-status": "connection-state-title",
        sensors: "sensor-title",
        calibration: "calibration-title",
        ready: "ready-title",
      } as const
    )[view.screen];
    if (
      this.lastScreen &&
      this.lastScreen !== view.screen &&
      !this.settingsOpen
    )
      this.get(heading).focus({ preventScroll: true });
    this.lastScreen = view.screen;
    return view;
  }
  preview(live: boolean, manual: boolean) {
    this.text(
      "preview-label",
      manual
        ? "Manual test · not phone movement"
        : live
          ? "Movement detected · this is your phone"
          : "Move your phone gently to see it here",
    );
    this.get("preview-dot").dataset.live = String(live && !manual);
  }
}
