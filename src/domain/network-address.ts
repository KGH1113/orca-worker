import { isIPv6 } from "node:net";
import { clip } from "../shared/text.ts";

export type AddressKind = "loopback" | "tailscale";
export type AddressCheck =
  | { ok: true; kind: AddressKind; address: string }
  | { ok: false; reason: string };

interface ParsedIp {
  version: 4 | 6;
  text: string;
  bytes: number[];
}

const IPV4_OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4_PATTERN = new RegExp(`^(?:${IPV4_OCTET}\\.){3}${IPV4_OCTET}$`);
const TAILSCALE_V6_PREFIX = [0xfd, 0x7a, 0x11, 0x5c, 0xa1, 0xe0]; // fd7a:115c:a1e0::/48

/** Strict IP literal parser. "127.1", leading zeros and zone ids are not addresses here. */
function parseIp(value: unknown): ParsedIp | null {
  if (typeof value !== "string") return null;
  if (IPV4_PATTERN.test(value)) {
    return { version: 4, text: value, bytes: value.split(".").map(Number) };
  }
  if (value.includes("%") || !isIPv6(value)) return null;
  let text: string;
  try {
    text = new URL(`http://[${value}]/`).hostname.slice(1, -1); // RFC 5952 form
  } catch {
    return null;
  }
  const bytes = ipv6Bytes(text);
  return bytes ? { version: 6, text, bytes } : null;
}

function ipv6Bytes(text: string): number[] | null {
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  let groups = head;
  if (halves.length === 2) {
    const tail = halves[1] ? halves[1].split(":") : [];
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    groups = [...head, ...Array<string>(missing).fill("0"), ...tail];
  }
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/i.test(group))) return null;
  return groups.flatMap((group) => {
    const n = Number.parseInt(group, 16);
    return [n >> 8, n & 0xff];
  });
}

function kindOf(ip: ParsedIp): AddressKind | null {
  const b = ip.bytes;
  if (ip.version === 4) {
    if (b[0] === 127) return "loopback";
    if (b[0] === 100 && ((b[1] ?? 0) & 0xc0) === 64) return "tailscale"; // 100.64.0.0/10
    return null;
  }
  if (b.slice(0, 15).every((x) => x === 0) && b[15] === 1) return "loopback";
  if (TAILSCALE_V6_PREFIX.every((x, i) => b[i] === x)) return "tailscale";
  return null;
}

/**
 * Accepts loopback and Tailscale addresses only. Wildcards, LAN and public addresses,
 * and ambiguous spellings are refused with a reason.
 */
export function checkAddress(value: unknown): AddressCheck {
  const ip = parseIp(value);
  if (!ip) return { ok: false, reason: `not an IP literal: ${clip(JSON.stringify(value))}` };
  if (ip.bytes.every((x) => x === 0)) return { ok: false, reason: `wildcard address ${ip.text}` };
  const kind = kindOf(ip);
  if (!kind) return { ok: false, reason: `${ip.text} is neither loopback nor a Tailscale address` };
  return { ok: true, kind, address: ip.text };
}

/** Canonical text for comparisons. IPv4-mapped IPv6 (`::ffff:a.b.c.d`) becomes IPv4. */
export function normalizeIp(value: unknown): string | null {
  const ip = parseIp(value);
  if (!ip) return null;
  const b = ip.bytes;
  const mapped = ip.version === 6 && b.slice(0, 10).every((x) => x === 0) && b[10] === 0xff;
  return mapped && b[11] === 0xff ? b.slice(12).join(".") : ip.text;
}
