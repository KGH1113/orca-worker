import type { WebAsset, WebAssets } from "../../application/ports/web-assets.ts";
import { BASE_HEADERS } from "../http/responder.ts";
import { BOOT_ELEMENT, DASHBOARD_PATH } from "./contract.ts";

const ASSET_PATH = `${DASHBOARD_PATH}/assets`;

/** Everything comes from this origin; nothing inline runs and nobody can frame the page. */
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  // The fonts are embedded in the style sheet.
  "font-src data:",
  "connect-src 'self'",
  "img-src data:",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join("; ");

export function assetPath(asset: WebAsset): string {
  return `${ASSET_PATH}/${asset.name}`;
}

/** Serves a content-hashed asset in the best encoding prepared at build time. */
export function assetResponse(asset: WebAsset, request: Request): Response {
  const encoding = pickEncoding(request.headers.get("accept-encoding") ?? "");
  return new Response(asset[encoding], {
    headers: {
      "content-type": asset.type,
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      vary: "accept-encoding",
      ...(encoding === "identity" ? {} : { "content-encoding": encoding }),
    },
  });
}

/** The page shell. State is embedded, so the first render needs no further request. */
export class DashboardPage {
  private readonly head: string;
  private readonly preload: string;

  constructor(assets: WebAssets) {
    const script = assetPath(assets.script);
    const style = assetPath(assets.style);
    this.preload = `<${style}>; rel=preload; as=style, <${script}>; rel=modulepreload`;
    this.head =
      `<!doctype html><html lang="ko"><head><meta charset="utf-8">` +
      `<meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<meta name="color-scheme" content="dark"><meta name="theme-color" content="#131315">` +
      `<title>orca-worker</title>` +
      `<link rel="icon" href="data:,"><link rel="stylesheet" href="${style}">` +
      `<script type="module" src="${script}"></script></head><body><div id="root"></div>` +
      `<script type="application/json" id="${BOOT_ELEMENT}">`;
  }

  render(status: number, bootJson: string): Response {
    // "<" is the only character that could end the data block early.
    const boot = bootJson.replaceAll("<", "\\u003c");
    return new Response(`${this.head}${boot}</script></body></html>`, {
      status,
      headers: {
        ...BASE_HEADERS,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": CONTENT_SECURITY_POLICY,
        "referrer-policy": "same-origin",
        "x-frame-options": "DENY",
        link: this.preload,
      },
    });
  }
}

/** Browsers offer br only on secure origins, so gzip is what plain HTTP clients get. */
function pickEncoding(accepted: string): "br" | "gzip" | "identity" {
  const offered = new Set(
    accepted
      .toLowerCase()
      .split(",")
      .map((part) => part.trim())
      .filter((part) => !/;\s*q=0(\.0*)?$/.test(part))
      .map((part) => part.split(";")[0]?.trim()),
  );
  if (offered.has("br")) return "br";
  return offered.has("gzip") ? "gzip" : "identity";
}
