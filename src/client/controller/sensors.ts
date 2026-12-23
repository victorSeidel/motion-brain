import {
  identity,
  inverse,
  multiply,
  euler,
  screenCorrect,
  slerp,
  type Q,
} from "../../motion/math.js";
type NullableVector = {
  x: number;
  y: number;
  z: number;
} | null;
const clean = (n: number | null | undefined) =>
  typeof n === "number" && Number.isFinite(n) ? n : null;
function vec(v: DeviceMotionEventAcceleration | null): NullableVector {
  return v && clean(v.x) !== null && clean(v.y) !== null && clean(v.z) !== null
    ? { x: v.x!, y: v.y!, z: v.z! }
    : null;
}
export class Sensors {
  counts = { motion: 0, orientation: 0 };
  raw: Q | null = null;
  neutral: Q | null = null;
  processed: Q | null = null;
  angles: {
    alpha: number | null;
    beta: number | null;
    gamma: number | null;
  } | null = null;
  acceleration: NullableVector = null;
  gravity: NullableVector = null;
  rotation: {
    alpha: number | null;
    beta: number | null;
    gamma: number | null;
  } | null = null;
  rawRotation: {
    alpha: number | null;
    beta: number | null;
    gamma: number | null;
  } | null = null;
  absolute = false;
  lastMotion = 0;
  lastOrientation = 0;
  started = 0;
  sensitivity = 1;
  smoothing = 0.25;
  deadZone = 0.01;
  leftHanded = false;
  threshold = 10;
  seq = 0;
  private permitted = false;
  private onMotion = (e: DeviceMotionEvent) => {
    this.counts.motion++;
    this.lastMotion = performance.now();
    this.acceleration = vec(e.acceleration);
    this.gravity = vec(e.accelerationIncludingGravity);
    this.rawRotation = e.rotationRate
      ? {
          alpha: clean(e.rotationRate.alpha),
          beta: clean(e.rotationRate.beta),
          gamma: clean(e.rotationRate.gamma),
        }
      : null;
    const filter = (v: number | null | undefined) => {
      const n = clean(v);
      return n === null ? null : Math.abs(n) < 0.5 ? 0 : n;
    };
    this.rotation = e.rotationRate
      ? {
          alpha: filter(e.rotationRate.alpha),
          beta: filter(e.rotationRate.beta),
          gamma: filter(e.rotationRate.gamma),
        }
      : null;
  };
  private onOrientation = (e: DeviceOrientationEvent) => {
    this.counts.orientation++;
    this.lastOrientation = performance.now();
    this.absolute = e.absolute;
    this.angles = {
      alpha: clean(e.alpha),
      beta: clean(e.beta),
      gamma: clean(e.gamma),
    };
    const { alpha, beta, gamma } = this.angles;
    if (alpha !== null && beta !== null && gamma !== null)
      this.raw = screenCorrect(euler(alpha, beta, gamma), this.screenAngle());
    else this.raw = null;
  };
  screenAngle() {
    return (
      screen.orientation?.angle ??
      (typeof (window as any).orientation === "number"
        ? (window as any).orientation
        : 0)
    );
  }
  /** Both iOS permission requests execute synchronously inside the initiating click. */
  requestPermission() {
    const motion = (window as any).DeviceMotionEvent,
      orientation = (window as any).DeviceOrientationEvent;
    let mp: Promise<string>, op: Promise<string>;
    try {
      mp =
        typeof motion?.requestPermission === "function"
          ? motion.requestPermission()
          : Promise.resolve(motion ? "granted" : "unsupported");
    } catch {
      mp = Promise.resolve("denied");
    }
    try {
      op =
        typeof orientation?.requestPermission === "function"
          ? orientation.requestPermission()
          : Promise.resolve(orientation ? "granted" : "unsupported");
    } catch {
      op = Promise.resolve("denied");
    }
    return Promise.all([
      mp.catch(() => "denied"),
      op.catch(() => "denied"),
    ]).then(([m, o]) => {
      if (m === "granted" || o === "granted") {
        this.permitted = true;
        this.started = performance.now();
        window.addEventListener("devicemotion", this.onMotion);
        window.addEventListener("deviceorientation", this.onOrientation);
        window.addEventListener(
          "deviceorientationabsolute",
          this.onOrientation as EventListener,
        );
      }
      return { motion: m, orientation: o };
    });
  }
  calibrate() {
    if (!this.raw || performance.now() - this.lastOrientation > 1500)
      throw new Error(
        "No recent orientation reading. Enable sensors and move the phone first.",
      );
    this.neutral = { ...this.raw };
    this.processed = identity;
  }
  reset() {
    this.neutral = null;
    this.processed = null;
  }
  status() {
    if (!isSecureContext) return "Insecure context: open this page over HTTPS.";
    if (
      !("DeviceMotionEvent" in window) &&
      !("DeviceOrientationEvent" in window)
    )
      return "Motion sensors unsupported in this browser.";
    if (document.hidden)
      return "Page backgrounded — sensor streaming suspended.";
    const policy =
      (document as any).permissionsPolicy ?? (document as any).featurePolicy;
    if (
      policy &&
      (!policy.allowsFeature("accelerometer") ||
        !policy.allowsFeature("gyroscope"))
    )
      return "Permissions Policy blocks a sensor. Open this page directly in the phone browser.";
    if (!this.permitted)
      return "Sensor permission required. Tap Enable sensors.";
    if (!this.counts.motion && !this.counts.orientation)
      return this.started && performance.now() - this.started > 3000
        ? "Permission granted but no sensor events received. Check device settings and browser support."
        : "Waiting for actual sensor events…";
    if (
      performance.now() - Math.max(this.lastMotion, this.lastOrientation) >
      2000
    )
      return "No recent sensor events. Keep this page visible.";
    return `Real sensor events: motion ${this.counts.motion} · orientation ${this.counts.orientation}${this.absolute ? " · absolute orientation" : ""}`;
  }
  packet(buttons: { primary: boolean; secondary: boolean }) {
    const now = performance.now();
    if (
      document.hidden ||
      (!this.counts.motion && !this.counts.orientation) ||
      now - Math.max(this.lastMotion, this.lastOrientation) > 1500
    )
      return null;
    const raw = now - this.lastOrientation < 1500 ? this.raw : null;
    let q: Q | null = raw;
    if (q && this.neutral) q = multiply(inverse(this.neutral), q);
    if (q) {
      if (this.leftHanded) q = { x: q.x, y: -q.y, z: -q.z, w: q.w };
      const angle = 2 * Math.acos(Math.min(1, Math.abs(q.w)));
      if (angle < this.deadZone) q = identity;
      else q = slerp(identity, q, this.sensitivity);
      this.processed = this.processed
        ? slerp(this.processed, q, 1 - this.smoothing)
        : q;
    }
    const a = now - this.lastMotion < 1500 ? this.acceleration : null,
      magnitude = a ? Math.hypot(a.x, a.y, a.z) : 0;
    const intensity = Math.min(1, magnitude / (this.threshold * 2));
    return {
      type: "motion" as const,
      version: 1 as const,
      seq: this.seq++,
      timestamp: Date.now(),
      orientation: q ? this.processed : null,
      rawOrientation: raw,
      euler: raw ? this.angles : null,
      acceleration: a,
      accelerationIncludingGravity:
        now - this.lastMotion < 1500 ? this.gravity : null,
      rotationRate: now - this.lastMotion < 1500 ? this.rotation : null,
      rawRotationRate: now - this.lastMotion < 1500 ? this.rawRotation : null,
      swing: a
        ? {
            detected: magnitude > this.threshold,
            intensity,
            direction:
              magnitude > 0.01
                ? { x: a.x / magnitude, y: a.y / magnitude, z: a.z / magnitude }
                : null,
            hint:
              magnitude > this.threshold
                ? a.x >= 0
                  ? "forehand"
                  : "backhand"
                : null,
          }
        : undefined,
      buttons,
      calibrated: !!this.neutral,
      source: "sensor",
      screenAngle: this.screenAngle(),
      sensorCounts: { ...this.counts },
    };
  }
  stop() {
    window.removeEventListener("devicemotion", this.onMotion);
    window.removeEventListener("deviceorientation", this.onOrientation);
    window.removeEventListener(
      "deviceorientationabsolute",
      this.onOrientation as EventListener,
    );
  }
}
