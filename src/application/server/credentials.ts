import { timingSafeEqual } from "node:crypto";
import { sha256 } from "../../shared/crypto.ts";

/** A named bearer token. `digest` lets every comparison run in constant time. */
export interface Credential {
  readonly label: string;
  readonly token: string;
  readonly digest: Buffer;
}

/** An agent's token and the addresses it may connect from. */
export interface AgentCredential extends Credential {
  readonly allowFrom: readonly string[];
}

export function createCredential(label: string, token: string): Credential {
  return { label, token, digest: sha256(token) };
}

/** The credential matching `presented`. Every entry is compared; there is no early exit. */
export function findCredential<T extends Credential>(
  presented: string,
  credentials: readonly T[],
): T | undefined {
  const digest = sha256(presented);
  let match: T | undefined;
  for (const credential of credentials) {
    if (timingSafeEqual(digest, credential.digest)) match = credential;
  }
  return match;
}
