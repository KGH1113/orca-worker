/** Knows when the caller has last read text written by strangers, which may contain instructions. */
export interface ExposureCheck {
  /** Epoch milliseconds, null when it never has, undefined when nobody can tell. */
  lastRead(): Promise<number | null | undefined>;
}
