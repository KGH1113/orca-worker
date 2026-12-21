import type { WebAssets } from "../../application/ports/web-assets.ts";
import { buildWebAssets } from "./build-web-assets.ts";

/**
 * From source the front end is bundled at startup. `scripts/build.ts` replaces this module with
 * the finished files, so the standalone binary contains no bundling step.
 */
export function loadWebAssets(): Promise<WebAssets> {
  return buildWebAssets();
}
