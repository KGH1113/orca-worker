export const TIMEOUT_DEFAULT_S = 120;

/** Ceiling for any orca invocation. Configuration cannot raise it. */
export const TIMEOUT_MAX_S = 600;

/** How long an approval request stays valid. */
export const PENDING_TTL_S = 600;

export const MAX_PENDING = 64;
export const MAX_ARGV = 256;

/** One credential normally, two during a rotation window. */
export const MAX_CREDENTIALS = 2;

export const MIN_TOKEN_LENGTH = 32;
export const MIN_PASSPHRASE_LENGTH = 8;
