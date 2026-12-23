export interface Q {
  x: number;
  y: number;
  z: number;
  w: number;
}
export const identity: Q = { x: 0, y: 0, z: 0, w: 1 };
export function normalize(q: Q): Q {
  const n = Math.hypot(q.x, q.y, q.z, q.w);
  return n > 1e-9
    ? { x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n }
    : identity;
}
export function multiply(a: Q, b: Q): Q {
  return normalize({
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  });
}
export const inverse = (q: Q): Q => ({ x: -q.x, y: -q.y, z: -q.z, w: q.w });
export function euler(alpha: number, beta: number, gamma: number): Q {
  const d = Math.PI / 360;
  const z = { x: 0, y: 0, z: Math.sin(alpha * d), w: Math.cos(alpha * d) },
    x = { x: Math.sin(beta * d), y: 0, z: 0, w: Math.cos(beta * d) },
    y = { x: 0, y: Math.sin(gamma * d), z: 0, w: Math.cos(gamma * d) };
  return multiply(multiply(z, x), y);
}
/** pitch around X, yaw around Y, roll around Z; intrinsic Y-X-Z. */
export function pitchYawRoll(pitch: number, yaw: number, roll: number): Q {
  const d = Math.PI / 360;
  return multiply(
    multiply(
      { x: 0, y: Math.sin(yaw * d), z: 0, w: Math.cos(yaw * d) },
      { x: Math.sin(pitch * d), y: 0, z: 0, w: Math.cos(pitch * d) },
    ),
    { x: 0, y: 0, z: Math.sin(roll * d), w: Math.cos(roll * d) },
  );
}
export function slerp(a: Q, b: Q, t: number): Q {
  let dot = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w;
  if (dot < 0) {
    b = { x: -b.x, y: -b.y, z: -b.z, w: -b.w };
    dot = -dot;
  }
  if (dot > 0.9995)
    return normalize({
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      z: a.z + (b.z - a.z) * t,
      w: a.w + (b.w - a.w) * t,
    });
  const theta = Math.acos(Math.min(1, dot)),
    sin = Math.sin(theta),
    l = Math.sin((1 - t) * theta) / sin,
    r = Math.sin(t * theta) / sin;
  return {
    x: a.x * l + b.x * r,
    y: a.y * l + b.y * r,
    z: a.z * l + b.z * r,
    w: a.w * l + b.w * r,
  };
}
export function screenCorrect(q: Q, angle: number) {
  return multiply(q, {
    x: 0,
    y: 0,
    z: Math.sin((-angle * Math.PI) / 360),
    w: Math.cos((-angle * Math.PI) / 360),
  });
}
