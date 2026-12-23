import { z } from "zod";
import { profileNames } from "../controllers/profiles.js";
const finite = z.number().finite();
export const vector = z
  .object({
    x: finite.min(-10000).max(10000),
    y: finite.min(-10000).max(10000),
    z: finite.min(-10000).max(10000),
  })
  .strict();
export const angles = z
  .object({
    alpha: finite.min(-100000).max(100000).nullable(),
    beta: finite.min(-100000).max(100000).nullable(),
    gamma: finite.min(-100000).max(100000).nullable(),
  })
  .strict();
export const quaternion = z
  .object({
    x: finite.min(-2).max(2),
    y: finite.min(-2).max(2),
    z: finite.min(-2).max(2),
    w: finite.min(-2).max(2),
  })
  .strict()
  .refine((q) => {
    const n = Math.hypot(q.x, q.y, q.z, q.w);
    return n > 0.01 && n < 3;
  }, "Quaternion norm must be nonzero and near unity")
  .transform((q) => {
    const n = Math.hypot(q.x, q.y, q.z, q.w);
    return { x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n };
  });
export const createSessionSchema = z
  .object({
    gameId: z.string().min(1).max(80),
    gameName: z.string().min(1).max(120),
    protocolVersion: z.literal("1.0").default("1.0"),
    maxControllers: z.number().int().min(1).max(4).default(1),
    controllerType: z.enum(profileNames).default("motion-paddle"),
    metadata: z
      .record(z.string(), z.unknown())
      .default({})
      .refine((v) => JSON.stringify(v).length <= 4096),
  })
  .strict();
export const pairSchema = z
  .object({
    pairingCode: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-HJ-NP-Z2-9]{6}$/),
    deviceName: z.string().trim().min(1).max(80),
    controllerType: z.enum(profileNames).default("motion-paddle"),
    protocolVersion: z.literal("1.0").default("1.0"),
  })
  .strict();
export const authSchema = z
  .object({
    type: z.literal("auth"),
    protocolVersion: z.literal("1.0"),
    role: z.enum(["host", "controller", "observer"]),
    sessionId: z.string().max(80),
    controllerId: z.string().max(80).optional(),
    token: z.string().min(20).max(200),
  })
  .strict();
export const motionSchema = z
  .object({
    type: z.literal("motion"),
    version: z.literal(1),
    seq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    timestamp: finite.nonnegative(),
    orientation: quaternion.nullable(),
    rawOrientation: quaternion.nullable().optional(),
    euler: angles.nullable().optional(),
    acceleration: vector.nullable().optional(),
    accelerationIncludingGravity: vector.nullable().optional(),
    rotationRate: angles.nullable().optional(),
    rawRotationRate: angles.nullable().optional(),
    swing: z
      .object({
        detected: z.boolean(),
        intensity: finite.min(0).max(1),
        direction: vector.nullable(),
        hint: z.enum(["forehand", "backhand"]).nullable().optional(),
      })
      .strict()
      .optional(),
    buttons: z
      .object({ primary: z.boolean(), secondary: z.boolean() })
      .strict()
      .optional(),
    calibrated: z.boolean(),
    source: z.enum(["sensor", "manual"]).default("sensor"),
    screenAngle: finite.optional(),
    sensorCounts: z
      .object({
        motion: z.number().int().nonnegative(),
        orientation: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
  })
  .strict();
export const messages = {
  button: z
    .object({
      type: z.literal("button"),
      button: z.enum(["primary", "secondary"]),
      pressed: z.boolean(),
    })
    .strict(),
  gesture: z
    .object({
      type: z.literal("gesture"),
      gesture: z.enum(["forehand", "backhand", "swing"]),
      intensity: finite.min(0).max(1),
    })
    .strict(),
  calibration: z
    .object({
      type: z.literal("calibration"),
      orientation: quaternion.nullable().optional(),
      requested: z.boolean().optional(),
    })
    .strict(),
  calibration_reset: z
    .object({ type: z.literal("calibration_reset") })
    .strict(),
  controller_status: z
    .object({
      type: z.literal("controller_status"),
      status: z.string().max(100),
      sensorCounts: z
        .object({
          motion: finite.nonnegative(),
          orientation: finite.nonnegative(),
        })
        .optional(),
    })
    .strict(),
  haptic: z
    .object({
      type: z.literal("haptic"),
      duration: z.number().int().min(0).max(200),
      intensity: finite.min(0).max(1).default(0.5),
      pattern: z
        .array(z.number().int().min(0).max(100))
        .max(5)
        .refine(
          (p) => p.reduce((a, b) => a + b, 0) <= 200,
          "Total pattern duration exceeds 200ms",
        )
        .optional(),
    })
    .strict(),
  game_feedback: z
    .object({
      type: z.literal("game_feedback"),
      event: z.string().max(80),
      intensity: finite.min(0).max(1).optional(),
      message: z.string().max(200).optional(),
    })
    .strict(),
  pause: z.object({ type: z.literal("pause") }).strict(),
  resume: z.object({ type: z.literal("resume") }).strict(),
  ping: z
    .object({
      type: z.literal("ping"),
      timestamp: finite,
      nonce: z.string().max(80).optional(),
    })
    .strict(),
  pong: z
    .object({
      type: z.literal("pong"),
      timestamp: finite,
      serverTime: finite.optional(),
      nonce: z.string().max(80).optional(),
    })
    .strict(),
};
