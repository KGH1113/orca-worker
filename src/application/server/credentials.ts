import { timingSafeEqual } from "node:crypto";
import type { Access } from "../../domain/access.ts";
import { sha256 } from "../../shared/crypto.ts";

/** A named bearer token. The server only knows its SHA-256, never the token itself. */
export interface Credential {
  readonly label: string;
  readonly digest: Buffer;
}

/** A caller's token and what it may do without asking. */
export interface CallerCredential extends Credential {
  readonly access: Access;
}

/** An agent's token and the addresses it may connect from. */
export interface AgentCredential extends Credential {
  readonly allowFrom: readonly string[];
}

/** Whether exactly this token is among them, with the same label and rights. */
export function isAmong(caller: CallerCredential, tokens: readonly CallerCredential[]): boolean {
  return tokens.some(
    ({ label, access, digest }) =>
      label === caller.label && access === caller.access && digest.equals(caller.digest),
  );
}

/** Labels whose token is gone, was replaced or may do something else than before. */
export function changedCallers(
  before: readonly CallerCredential[],
  after: readonly CallerCredential[],
): string[] {
  return before.filter((old) => !isAmong(old, after)).map(({ label }) => label);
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
