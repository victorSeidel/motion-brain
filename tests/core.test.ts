import { describe, it, expect, vi, afterEach } from "vitest";
import { MemoryCache } from "../src/cache/index.js";
import { motionSchema, quaternion } from "../src/validation/index.js";
import {
  normalize,
  multiply,
  inverse,
  euler,
  pitchYawRoll,
} from "../src/motion/math.js";
import {
  secret,
  hash,
  equal,
  pairingCode,
  passwordHash,
  passwordValid,
} from "../src/security/index.js";
import { loadConfig } from "../src/config/index.js";
const packet = {
  type: "motion",
  version: 1,
  seq: 0,
  timestamp: 1,
  orientation: { x: 0, y: 0, z: 0, w: 1 },
  calibrated: false,
};
afterEach(() => vi.useRealTimers());
describe("bounded hot cache", () => {
  it("expires entries and evicts least recently used", () => {
    vi.useFakeTimers();
    const c = new MemoryCache<number>(2, 100);
    c.set("a", 1);
    c.set("b", 2);
    expect(c.get("a")).toBe(1);
    c.set("c", 3);
    expect(c.get("b")).toBeUndefined();
    vi.advanceTimersByTime(101);
    expect(c.get("a")).toBeUndefined();
    c.cleanup();
    expect(c.size).toBe(0);
  });
});
describe("motion contract", () => {
  it("accepts unavailable sensor values without manufacturing readings", () => {
    expect(
      motionSchema.parse({ ...packet, orientation: null, acceleration: null })
        .orientation,
    ).toBeNull();
  });
  it("normalizes valid quaternions", () => {
    expect(quaternion.parse({ x: 0, y: 0, z: 0, w: 1.2 }).w).toBe(1);
  });
  it.each([
    { ...packet, orientation: { x: 0, y: 0, z: 0, w: 0 } },
    { ...packet, seq: -1 },
    { ...packet, orientation: { x: NaN, y: 0, z: 0, w: 1 } },
    { ...packet, timestamp: Infinity },
    { ...packet, sessionId: "spoof" },
    { ...packet, orientation: { x: 100, y: 0, z: 0, w: 1 } },
    { ...packet, calibrated: "yes" },
  ])("rejects malformed motion %#", (value) => {
    expect(motionSchema.safeParse(value).success).toBe(false);
  });
  it("relative neutral orientation is identity", () => {
    const q = euler(33, 89, -20);
    const relative = multiply(inverse(q), q);
    expect(relative.w).toBeCloseTo(1);
    expect(relative.x).toBeCloseTo(0);
    expect(
      Math.hypot(...Object.values(normalize(pitchYawRoll(15, 20, 30)))),
    ).toBeCloseTo(1);
  });
});
describe("credential and startup safeguards", () => {
  it("generates distinct secrets and uses stable keyed hashes", () => {
    const a = secret(),
      b = secret();
    expect(a).not.toBe(b);
    expect(equal(hash(a, "key"), hash(a, "key"))).toBe(true);
    expect(equal(hash(a, "key"), hash(b, "key"))).toBe(false);
  });
  it("generates collision-resistant unambiguous pairing codes", () => {
    const codes = new Set(Array.from({ length: 5000 }, pairingCode));
    expect(codes.size).toBe(5000);
    for (const c of codes) expect(c).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
  });
  it("validates administrator passwords", () => {
    const h = passwordHash("long-test-secret");
    expect(passwordValid("long-test-secret", h)).toBe(true);
    expect(passwordValid("wrong", h)).toBe(false);
  });
  it("fails closed without production secrets", () => {
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow();
  });
});
