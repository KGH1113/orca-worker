import type { Exposure } from "../../domain/exposure.ts";

/** Knows what the caller has read. Undefined when nobody can tell. */
export interface ExposureCheck {
  last(): Promise<Exposure | undefined>;
}
