import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { Sensors } from "../src/client/controller/sensors.js";
let target: EventTarget, sensors: Sensors, calls: string[];
beforeEach(() => {
  target = new EventTarget();
  calls = [];
  vi.stubGlobal(
    "window",
    Object.assign(target, {
      DeviceMotionEvent: {
        requestPermission: () => {
          calls.push("motion");
          return Promise.resolve("granted");
        },
      },
      DeviceOrientationEvent: {
        requestPermission: () => {
          calls.push("orientation");
          return Promise.resolve("granted");
        },
      },
    }),
  );
  vi.stubGlobal("screen", { orientation: { angle: 0 } });
  vi.stubGlobal("document", { hidden: false });
  vi.stubGlobal("isSecureContext", true);
  sensors = new Sensors();
});
afterEach(() => {
  sensors.stop();
  vi.unstubAllGlobals();
});
const buttons = { primary: false, secondary: false };
function sensorEvent(type: string, values: Record<string, unknown>) {
  target.dispatchEvent(Object.assign(new Event(type), values));
}
it("invokes both iOS permission APIs before awaiting", async () => {
  const permission = sensors.requestPermission();
  expect(calls).toEqual(["motion", "orientation"]);
  await permission;
});
it("does not stream merely because permission was granted", async () => {
  await sensors.requestPermission();
  expect(sensors.counts).toEqual({ motion: 0, orientation: 0 });
  expect(sensors.packet(buttons)).toBeNull();
  expect(sensors.status()).toContain("Waiting for actual sensor events");
});
it("preserves unavailable channels and raw rotation independently from filtering", async () => {
  await sensors.requestPermission();
  sensorEvent("devicemotion", {
    acceleration: { x: null, y: 1, z: 2 },
    accelerationIncludingGravity: null,
    rotationRate: { alpha: 0.1, beta: null, gamma: 3 },
  });
  const packet = sensors.packet(buttons)!;
  expect(packet.acceleration).toBeNull();
  expect(packet.orientation).toBeNull();
  expect(packet.rotationRate).toEqual({ alpha: 0, beta: null, gamma: 3 });
  expect(packet.rawRotationRate).toEqual({ alpha: 0.1, beta: null, gamma: 3 });
  expect(packet.swing).toBeUndefined();
  expect(sensors.counts.motion).toBe(1);
});
it("calibrates real-event input relative to neutral and clears incomplete readings", async () => {
  await sensors.requestPermission();
  sensorEvent("deviceorientation", {
    alpha: 20,
    beta: 35,
    gamma: 8,
    absolute: false,
  });
  sensors.calibrate();
  expect(sensors.packet(buttons)!.orientation!.w).toBeCloseTo(1);
  sensorEvent("deviceorientation", {
    alpha: null,
    beta: 35,
    gamma: 8,
    absolute: false,
  });
  expect(sensors.packet(buttons)!.orientation).toBeNull();
});
it("suspends streaming when the page is backgrounded", async () => {
  await sensors.requestPermission();
  sensorEvent("deviceorientation", {
    alpha: 0,
    beta: 0,
    gamma: 0,
    absolute: false,
  });
  (document as unknown as { hidden: boolean }).hidden = true;
  expect(sensors.packet(buttons)).toBeNull();
  expect(sensors.status()).toContain("backgrounded");
});
