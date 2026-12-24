import { describe, expect, test } from "bun:test";
import type { ExposureCheck } from "../../src/application/ports/exposure.ts";
import { Consent } from "../../src/application/server/consent.ts";
import { Grants } from "../../src/domain/grants.ts";

function clock() {
  const time = { at: 1_000_000 };
  return { time, now: () => time.at };
}

describe("grants", () => {
  test("a grant is for one label and lasts exactly an hour", () => {
    const { time, now } = clock();
    const grants = new Grants(now);
    grants.give("arlo", "cli");
    expect(grants.holds("arlo")).toBe(true);
    for (const other of ["Arlo", "arlo ", "other", ""]) expect(grants.holds(other)).toBe(false);
    time.at += 3_599_999;
    expect(grants.holds("arlo")).toBe(true);
    time.at += 1;
    expect(grants.holds("arlo")).toBe(false);
    expect(grants.list()).toEqual([]);
    expect(grants.end("arlo")).toBe(false);
    expect(grants.removeExpired()).toEqual([]);
  });

  test("a second grant starts the hour again, and ending it takes it all back", () => {
    const { time, now } = clock();
    const grants = new Grants(now);
    grants.give("arlo", "cli");
    time.at += 1_800_000;
    grants.give("arlo", "dashboard");
    time.at += 1_800_000;
    expect(grants.holds("arlo")).toBe(true);
    expect(grants.end("arlo")).toBe(true);
    expect(grants.holds("arlo")).toBe(false);
  });
});

describe("consent", () => {
  function consent(exposure: ExposureCheck) {
    const { time, now } = clock();
    const events: string[] = [];
    const service = new Consent({
      now,
      exposure,
      audit: { record: (event) => void events.push(event) },
      logger: { info: () => {}, warn: () => {} },
      changed: () => {},
    });
    return { service, time, events };
  }

  test("reading strangers' text after a grant ends it for good", async () => {
    const state: { read: number | null } = { read: null };
    const { service, time, events } = consent({ lastRead: async () => state.read });
    service.give("arlo", "cli");
    expect(await service.covers("arlo")).toBe(true);
    time.at += 60_000;
    state.read = time.at - 1;
    expect(await service.covers("arlo")).toBe(false);
    // Waiting does not bring it back, however long ago the reading is by then.
    time.at += 30 * 60_000;
    expect(await service.covers("arlo")).toBe(false);
    expect(service.list()).toEqual([]);
    expect(events).toEqual(["granted", "grant_ended"]);
  });

  test("text read shortly before a grant holds it back for ten minutes", async () => {
    const { service, time } = consent({ lastRead: async () => 1_000_000 - 60_000 });
    service.give("arlo", "cli");
    expect(await service.covers("arlo")).toBe(false);
    time.at += 9 * 60_000;
    expect(await service.covers("arlo")).toBe(true);
  });

  test("a grant does not count while nobody can tell what was read, but it lives on", async () => {
    const state: { read: number | null | undefined } = { read: undefined };
    const { service } = consent({ lastRead: async () => state.read });
    service.give("arlo", "cli");
    expect(await service.covers("arlo")).toBe(false);
    state.read = null;
    expect(await service.covers("arlo")).toBe(true);
  });

  test("nobody is asked about exposure for a token without a grant", async () => {
    let asked = 0;
    const { service } = consent({
      lastRead: async () => {
        asked += 1;
        return null;
      },
    });
    expect(await service.covers("arlo")).toBe(false);
    expect(asked).toBe(0);
  });

  test("a grant that ends or runs out while exposure is checked does not count", async () => {
    for (const interrupt of ["end", "expire"]) {
      const answer = Promise.withResolvers<null>();
      const { service, time } = consent({ lastRead: () => answer.promise });
      service.give("arlo", "cli");
      const covered = service.covers("arlo");
      if (interrupt === "end") service.end("arlo", "dashboard");
      else time.at += 3_600_000;
      answer.resolve(null);
      expect(await covered).toBe(false);
    }
  });

  test("giving and ending a grant are recorded once", () => {
    const { service, events } = consent({ lastRead: async () => null });
    service.give("arlo", "cli");
    expect(service.end("arlo", "cli")).toBe(true);
    expect(service.end("arlo", "cli")).toBe(false);
    expect(events).toEqual(["granted", "grant_ended"]);
  });
});
