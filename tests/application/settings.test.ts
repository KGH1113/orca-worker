import { expect, test } from "bun:test";
import { effectiveTimeout } from "../../src/application/server/settings.ts";

test("the requested timeout applies up to the configured ceiling", () => {
  const timeout = { defaultS: 120, maxS: 600 };
  expect(effectiveTimeout(timeout, null)).toBe(120);
  expect(effectiveTimeout(timeout, 5)).toBe(5);
  expect(effectiveTimeout(timeout, 99_999)).toBe(600);
});
