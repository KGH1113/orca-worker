/** `reading`: the caller works on a stranger's text. `stopped`: a person has stopped the caller. */
export const HOLDS = ["reading", "stopped"] as const;
export type Hold = (typeof HOLDS)[number];

/** What the caller has read that strangers wrote. Such a text may contain instructions. */
export interface Exposure {
  /**
   * When it last did, by the clock of whoever keeps watch, or null for never. Every reading has a
   * later time than the one before, so two different times mean that something was read in between.
   */
  readonly at: number | null;
  /** When a person last stopped the caller, by the same clock, or null for never. */
  readonly stoppedAt: number | null;
  /** Why a person's word counts for one request only right now. */
  readonly hold: Hold | null;
}

export const NEVER_EXPOSED: Exposure = { at: null, stoppedAt: null, hold: null };

/**
 * Whether a word given for what was known no longer counts. An earlier time than the known one
 * is a reason as well: whoever keeps watch has lost its memory, and with it what came after.
 */
export function isOutdated(known: Exposure, now: Exposure): boolean {
  return now.hold !== null || now.at !== known.at || now.stoppedAt !== known.stoppedAt;
}
