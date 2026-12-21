import { z } from "zod";
import { MAX_ARGV } from "../domain/limits.ts";

/** argv as accepted from callers and over the agent link. Messages double as HTTP 400 details. */
export const argvSchema = z
  .array(
    z
      .string({ error: "argv elements must be strings" })
      .min(1, "argv elements must be non-empty strings")
      .refine((value) => !value.includes("\0"), "argv elements must not contain NUL")
      .refine((value) => value.isWellFormed(), "argv elements must be valid Unicode"),
    { error: "argv must be an array of strings" },
  )
  .min(1, "argv must not be empty")
  .max(MAX_ARGV, "argv has too many elements");
