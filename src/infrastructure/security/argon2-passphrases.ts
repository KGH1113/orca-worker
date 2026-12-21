import type { PassphraseVerifier } from "../../application/ports/passphrase.ts";

const ARGON2 = { algorithm: "argon2id", memoryCost: 65_536, timeCost: 3 } as const;
const ARGON2_PATTERN =
  /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/;

/** OWASP minimums for argon2id: 19 MiB of memory and two passes. */
const MIN_MEMORY_KIB = 19_456;
const MIN_TIME_COST = 2;

export function hashPassphrase(passphrase: string): Promise<string> {
  return Bun.password.hash(passphrase, ARGON2);
}

/** Dashboard passphrases as argon2id hashes. */
export const argon2Passphrases: PassphraseVerifier = {
  async verify(passphrase, hash) {
    try {
      return await Bun.password.verify(passphrase, hash);
    } catch {
      return false;
    }
  },
};

/** True for argon2id PHC strings with acceptable cost parameters. */
export function isPassphraseHash(hash: string): boolean {
  const match = ARGON2_PATTERN.exec(hash);
  if (!match) return false;
  const [memory, time, lanes] = match.slice(1).map(Number) as [number, number, number];
  return (
    memory >= MIN_MEMORY_KIB &&
    memory <= 4_194_304 &&
    time >= MIN_TIME_COST &&
    time <= 20 &&
    lanes <= 16
  );
}
