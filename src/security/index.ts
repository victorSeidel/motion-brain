import {
  randomBytes,
  createHmac,
  timingSafeEqual,
  scryptSync,
} from "node:crypto";
export const secret = () => randomBytes(32).toString("base64url");
export const id = () => randomBytes(18).toString("base64url");
export const hash = (token: string, key: string) =>
  createHmac("sha256", key).update(token).digest("hex");
export function equal(a: string, b: string) {
  const x = new Uint8Array(Buffer.from(a)),
    y = new Uint8Array(Buffer.from(b));
  return x.length === y.length && timingSafeEqual(x, y);
}
export function passwordHash(value: string) {
  const salt = randomBytes(16).toString("hex");
  return `scrypt:${salt}:${scryptSync(value, salt, 64).toString("hex")}`;
}
export function passwordValid(value: string, stored: string) {
  const [kind, salt, h] = stored.split(":");
  return (
    kind === "scrypt" &&
    !!salt &&
    !!h &&
    equal(scryptSync(value, salt, 64).toString("hex"), h)
  );
}
export function pairingCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from(randomBytes(6), (n) => alphabet[n & 31]).join("");
}
