import * as path from "node:path";
import { brotliCompressSync, constants } from "node:zlib";
import type { WebAsset, WebAssets } from "../../application/ports/web-assets.ts";

const ENTRY = path.resolve(import.meta.dir, "../../../web/main.tsx");

/** Bundles the dashboard front end and compresses it once, so serving it costs nothing. */
export async function buildWebAssets(): Promise<WebAssets> {
  const result = await Bun.build({
    entrypoints: [ENTRY],
    target: "browser",
    format: "esm",
    minify: true,
    naming: "[name]-[hash].[ext]",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const find = (extension: string) => {
    const output = result.outputs.find((candidate) => candidate.path.endsWith(extension));
    if (!output) throw new Error(`the dashboard build has no ${extension} output`);
    return output;
  };
  return {
    script: await toAsset(find(".js"), "text/javascript; charset=utf-8"),
    style: await toAsset(find(".css"), "text/css; charset=utf-8"),
  };
}

async function toAsset(output: Bun.BuildArtifact, type: string): Promise<WebAsset> {
  const identity = new Uint8Array(await output.arrayBuffer());
  return {
    name: path.basename(output.path),
    type,
    identity,
    gzip: Bun.gzipSync(identity, { level: 9 }),
    br: new Uint8Array(
      brotliCompressSync(identity, {
        params: {
          [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
          [constants.BROTLI_PARAM_SIZE_HINT]: identity.length,
        },
      }),
    ),
  };
}
