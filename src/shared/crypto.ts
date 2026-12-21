import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export function sha256(text: string): Buffer {
  return createHash("sha256").update(text, "utf8").digest();
}

export function sha256Hex(text: string): string {
  return sha256(text).toString("hex");
}

/** Constant-time equality for strings of any length. */
export function secretsEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

/** 256-bit random token as hex. */
export function randomToken(): string {
  return randomHex(32);
}

export function randomHex(bytes: number): string {
  return randomBytes(bytes).toString("hex");
}

export function randomUrlToken(bytes: number): string {
  return randomBytes(bytes).toString("base64url");
}
