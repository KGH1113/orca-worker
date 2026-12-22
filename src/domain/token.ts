import { randomHex } from "../shared/crypto.ts";

const SHAPE = "owt_[0-9a-f]{64}";

/** Only this shape is ever accepted, so every token that leaks into a text can be recognized. */
export const TOKEN_PATTERN = new RegExp(`^${SHAPE}$`);
export const TOKENS_IN_TEXT = new RegExp(SHAPE, "gi");

/** A new token with 256 bits of randomness. */
export function createToken(): string {
  return `owt_${randomHex(32)}`;
}
