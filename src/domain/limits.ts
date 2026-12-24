export const TIMEOUT_DEFAULT_S = 120;

/** Ceiling for any orca invocation. Configuration cannot raise it. */
export const TIMEOUT_MAX_S = 600;

/** How long an approval request stays valid. */
export const PENDING_TTL_S = 600;

/** How long a token may act without asking once a person allowed it. */
export const GRANT_TTL_S = 3600;

/** How long after reading strangers' text a caller is not trusted to act on its own. */
export const EXPOSURE_MS = 10 * 60_000;

export const MAX_PENDING = 64;
/** More than a person can look at with care, and one token must not take the places of another. */
export const MAX_PENDING_PER_TOKEN = 8;
export const MAX_ARGV = 256;
/** Longest `detail` of a refusal: one that lists every flag of a command has to fit. */
export const MAX_DETAIL_CHARS = 1000;

/** One credential normally, two during a rotation window. */
export const MAX_CREDENTIALS = 2;

export const MIN_PASSPHRASE_LENGTH = 8;
