declare const BUILD_SHA: string | undefined;

export const VERSION = "0.5.0";

/** Commit baked in with `bun build --define BUILD_SHA='"<sha>"'`; "dev" when run from source. */
export const BUILD = typeof BUILD_SHA === "string" ? BUILD_SHA : "dev";

export const MIN_BUN_VERSION = "1.5.0";
