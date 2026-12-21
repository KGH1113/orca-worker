import { ConfigError } from "../../domain/errors.ts";
import { checkAddress } from "../../domain/network-address.ts";
import { isExecutable } from "../filesystem/user-path.ts";

const TAILSCALE_BINARIES = [
  "/opt/homebrew/bin/tailscale",
  "/usr/local/bin/tailscale",
  "/usr/bin/tailscale",
  "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
];

/** This machine's Tailscale addresses according to `tailscale ip`, or null when unknown. */
export function tailscaleAddresses(): Set<string> | null {
  const candidates = [Bun.which("tailscale"), ...TAILSCALE_BINARIES].filter(
    (file, index, all): file is string =>
      file !== null && all.indexOf(file) === index && isExecutable(file),
  );
  for (const binary of candidates) {
    try {
      const done = Bun.spawnSync([binary, "ip"], {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "ignore",
        timeout: 5000,
      });
      if (done.exitCode !== 0) continue;
      const addresses = done.stdout
        .toString()
        .split(/\s+/)
        .map((word) => checkAddress(word))
        .flatMap((check) => (check.ok ? [check.address] : []));
      if (addresses.length > 0) return new Set(addresses);
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

/** Before binding: every Tailscale bind address must belong to this machine. */
export function verifyBindAddresses(bind: readonly string[]): void {
  const mesh = bind.filter((address) => {
    const check = checkAddress(address);
    return check.ok && check.kind === "tailscale";
  });
  if (mesh.length === 0) return;
  const own = tailscaleAddresses();
  if (!own) {
    throw new ConfigError(
      `cannot confirm that ${mesh.join(", ")} belongs to this machine (tailscale CLI missing or ` +
        `Tailscale down). If you checked \`tailscale ip\` yourself, set "verify_tailscale": false`,
    );
  }
  for (const address of mesh) {
    if (!own.has(address)) {
      const mine = [...own].sort().join(", ");
      throw new ConfigError(`bind address ${address} is not one of this machine's (${mine})`);
    }
  }
}
