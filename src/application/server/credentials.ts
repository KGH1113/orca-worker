import { timingSafeEqual } from "node:crypto";
import { sha256 } from "../../shared/crypto.ts";

/** A named bearer token. The server only knows its SHA-256, never the token itself. */
export interface Credential {
  readonly label: string;
  readonly digest: Buffer;
}

/** An agent's token and the addresses it may connect from. */
export interface AgentCredential extends Credential {
  readonly allowFrom: readonly string[];
}

/** The credential matching `presented`, in constant time: every entry is compared. */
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
