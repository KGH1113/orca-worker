/**
 * Compiles the standalone binary with the dashboard embedded.
 *
 *   bun scripts/build.ts [--target bun-linux-x64] [--sha <commit>] [--outfile dist/orca-worker]
 */
import * as path from "node:path";
import { parseArgs } from "node:util";
import type { WebAsset, WebAssets } from "../src/application/ports/web-assets.ts";
import { buildWebAssets } from "../src/infrastructure/web-assets/build-web-assets.ts";

const ROOT = path.resolve(import.meta.dir, "..");
const { values: options } = parseArgs({
  options: {
    target: { type: "string" },
    sha: { type: "string", default: "dev" },
    outfile: { type: "string", default: path.join(ROOT, "dist", "orca-worker") },
  },
});

const assets = await buildWebAssets();
await Bun.build({
  entrypoints: [path.join(ROOT, "src", "main.ts")],
  minify: true,
  define: { BUILD_SHA: JSON.stringify(options.sha) },
  plugins: [embed(assets)],
  compile: {
    outfile: path.resolve(options.outfile),
    ...(options.target ? { target: options.target as Bun.Build.CompileTarget } : {}),
  },
});

for (const { name, identity, gzip, br } of Object.values(assets) as WebAsset[]) {
  console.log(`${name}  ${kb(identity)} → gzip ${kb(gzip)}, br ${kb(br)}`);
}
console.log(`${options.outfile}  build ${options.sha}`);

/** Swaps the module that bundles at startup for one that contains the finished files. */
function embed(files: WebAssets): Bun.BunPlugin {
  const literal = (asset: WebAsset) => {
    const bytes = (data: Uint8Array) =>
      `Uint8Array.fromBase64("${Buffer.from(data).toString("base64")}")`;
    const { name, type, identity, gzip, br } = asset;
    return (
      `{name:${JSON.stringify(name)},type:${JSON.stringify(type)},` +
      `identity:${bytes(identity)},gzip:${bytes(gzip)},br:${bytes(br)}}`
    );
  };
  return {
    name: "embed-web-assets",
    setup(build) {
      build.onLoad({ filter: /[\\/]load-web-assets\.ts$/ }, () => ({
        loader: "js",
        contents:
          "export const loadWebAssets = async () => " +
          `({script:${literal(files.script)},style:${literal(files.style)}});`,
      }));
    },
  };
}

function kb(data: Uint8Array): string {
  return `${(data.length / 1024).toFixed(1)} kB`;
}
