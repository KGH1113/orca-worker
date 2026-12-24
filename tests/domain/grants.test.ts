import { describe, expect, test } from "bun:test";
import { Consent } from "../../src/application/server/consent.ts";
import { type Exposure, HOLDS, isOutdated, NEVER_EXPOSED } from "../../src/domain/exposure.ts";
import { Grants } from "../../src/domain/grants.ts";

const HOUR = 3_600_000;

function clock() {
  const time = { at: 1_000_000 };
  return { time, now: () => time.at };
}

function read(at: number): Exposure {
  return { ...NEVER_EXPOSED, at };
}

function word(label: string, length: "hour" | "day" = "hour", known = NEVER_EXPOSED) {
  return { label, givenBy: "cli", length, known } as const;
}

describe("what was read", () => {
  test("only something nobody knew about counts as new", () => {
    expect(isOutdated(NEVER_EXPOSED, NEVER_EXPOSED)).toBe(false);
    expect(isOutdated(NEVER_EXPOSED, read(1))).toBe(true);
    expect(isOutdated(read(5), read(5))).toBe(false);
    expect(isOutdated(read(5), read(6))).toBe(true);
    // Whoever keeps watch has lost its memory, so it cannot vouch for the time in between.
    expect(isOutdated(read(5), read(4))).toBe(true);
    expect(isOutdated(read(5), NEVER_EXPOSED)).toBe(true);
  });

  test("a text being worked on is always new, and nothing counts while the caller is stopped", () => {
    for (const hold of HOLDS) {
      for (const known of [NEVER_EXPOSED, read(5)]) {
        expect(isOutdated(known, { ...known, hold })).toBe(true);
      }
    }
  });

  test("a stop counts even when it is over by the time somebody looks", () => {
    const stopped = { ...read(5), stoppedAt: 6 };
    expect(isOutdated(read(5), stopped)).toBe(true);
    expect(isOutdated(stopped, stopped)).toBe(false);
    expect(isOutdated(stopped, { ...stopped, stoppedAt: 7 })).toBe(true);
  });
});

describe("grants", () => {
  test("a grant is for one label and lasts exactly an hour", () => {
    const { time, now } = clock();
    const grants = new Grants(now);
    const grant = grants.give(word("arlo"));
    expect(grants.find("arlo")).toBe(grant);
    for (const other of ["Arlo", "arlo ", "other", ""]) {
      expect(grants.find(other)).toBeUndefined();
    }
    time.at += HOUR - 1;
    expect(grants.find("arlo")).toBe(grant);
    time.at += 1;
    expect(grants.find("arlo")).toBeUndefined();
    expect(grants.list()).toEqual([]);
    expect(grants.end("arlo")).toBe(false);
    expect(grants.removeExpired()).toEqual([]);
  });

  test("a second grant starts the time again, and ending it takes it all back", () => {
    const { time, now } = clock();
    const grants = new Grants(now);
    grants.give(word("arlo"));
    time.at += HOUR / 2;
    const second = grants.give(word("arlo"));
    time.at += HOUR / 2;
    expect(grants.find("arlo")).toBe(second);
    expect(grants.end("arlo")).toBe(true);
    expect(grants.find("arlo")).toBeUndefined();
  });

  test("every end is noticed by whoever is about to give one, held or not", () => {
    const grants = new Grants(clock().now);
    const seen = [grants.revision("arlo")];
    grants.end("arlo");
    seen.push(grants.revision("arlo"));
    grants.endAll();
    seen.push(grants.revision("arlo"));
    expect(new Set(seen).size).toBe(3);
    const other = grants.revision("other");
    grants.end("arlo");
    expect(grants.revision("other")).toBe(other);
  });
});

describe("consent", () => {
  function consent(first = NEVER_EXPOSED) {
    const { time, now } = clock();
    const state: { read: Exposure | undefined; asked: number } = { read: first, asked: 0 };
    const events: string[] = [];
    const service = new Consent({
      now,
      exposure: {
        last: async () => {
          state.asked += 1;
          return state.read;
        },
      },
      audit: { record: (event) => void events.push(event) },
      logger: { info: () => {}, warn: () => {} },
      changed: () => {},
    });
    const give = (grant: ReturnType<typeof word>) =>
      service.give(grant, service.revision(grant.label));
    return { service, give, state, time, events };
  }

  test("reading strangers' text after a grant ends it for good", async () => {
    const { service, give, state, time, events } = consent();
    expect(await give(word("arlo"))).toBe(true);
    expect(await service.covers("arlo")).toBe(true);
    state.read = read(time.at + 60_000);
    expect(await service.covers("arlo")).toBe(false);
    // Waiting does not bring it back, however long ago the reading is by then.
    time.at += HOUR / 2;
    expect(await service.covers("arlo")).toBe(false);
    expect(service.list()).toEqual([]);
    expect(events).toEqual(["granted", "grant_ended"]);
  });

  test("it ends as soon as something was read, not only when the caller acts again", async () => {
    const { service, give, state } = consent();
    await give(word("arlo"));
    await give(word("chat", "day"));
    await service.sweep();
    expect(service.list()).toHaveLength(2);
    state.read = { ...NEVER_EXPOSED, hold: "reading" };
    await service.sweep();
    expect(service.list()).toEqual([]);
    state.read = NEVER_EXPOSED;
    expect(await service.covers("chat")).toBe(false);
  });

  test("a grant covers what the person knew about, however recent it was", async () => {
    const before = read(999_999);
    const { service, give } = consent(before);
    expect(await give(word("chat", "day", before))).toBe(true);
    expect(await service.covers("chat")).toBe(true);
  });

  test("a word does not cover what was read while the person was still deciding", async () => {
    const { service, give, state, events } = consent();
    const stopped = { ...NEVER_EXPOSED, stoppedAt: 5 };
    const holds = HOLDS.map((hold) => ({ ...NEVER_EXPOSED, hold }));
    for (const now of [read(5), stopped, ...holds, undefined]) {
      state.read = now;
      expect(await give(word("chat", "day"))).toBe(false);
    }
    expect(service.list()).toEqual([]);
    expect(events).toEqual([]);
  });

  test("the clock of whoever keeps watch does not matter", async () => {
    // Its time is days ahead of or behind the time here.
    for (const at of [1, 1_000_000 + 72 * HOUR]) {
      const { service, give, state } = consent(read(at));
      expect(await give(word("chat", "day", read(at)))).toBe(true);
      expect(await service.covers("chat")).toBe(true);
      state.read = read(at + 1);
      expect(await service.covers("chat")).toBe(false);
    }
  });

  test("a day's grant outlives the hour, but not the day", async () => {
    const { service, give, time } = consent();
    await give(word("chat", "day"));
    time.at += 23 * HOUR;
    expect(await service.covers("chat")).toBe(true);
    expect(service.list()).toMatchObject([{ label: "chat", length: "day", expiresIn: 3600 }]);
    time.at += HOUR;
    expect(await service.covers("chat")).toBe(false);
  });

  test("a grant does not count while nobody can tell what was read, but it lives on", async () => {
    const { service, give, state } = consent();
    await give(word("arlo"));
    state.read = undefined;
    expect(await service.covers("arlo")).toBe(false);
    await service.sweep();
    state.read = NEVER_EXPOSED;
    expect(await service.covers("arlo")).toBe(true);
  });

  test("nobody is asked what was read as long as there is no grant", async () => {
    const { service, state } = consent();
    expect(await service.covers("arlo")).toBe(false);
    await service.sweep();
    expect(state.asked).toBe(0);
  });

  test("a grant that ends or runs out while exposure is checked does not count", async () => {
    for (const interrupt of ["end", "endAll", "expire"]) {
      const { service, give, time } = consent();
      await give(word("arlo"));
      const covered = service.covers("arlo");
      if (interrupt === "end") service.end("arlo", "dashboard");
      else if (interrupt === "endAll") service.endAll("cli");
      else time.at += HOUR;
      expect(await covered).toBe(false);
    }
  });

  test("a word given before grants were ended comes too late", async () => {
    for (const interrupt of ["end", "endAll"]) {
      const { service, events } = consent();
      const revision = service.revision("arlo");
      const given = service.give(word("arlo"), revision);
      if (interrupt === "end") service.end("arlo", "dashboard");
      else service.endAll("cli");
      expect(await given).toBe(false);
      expect(await service.give(word("arlo"), revision)).toBe(false);
      expect(service.list()).toEqual([]);
      expect(events).toEqual([]);
    }
  });

  test("giving and ending a grant are recorded once", async () => {
    const { service, give, events } = consent();
    await give(word("arlo"));
    expect(service.end("arlo", "cli")).toBe(true);
    expect(service.end("arlo", "cli")).toBe(false);
    expect(events).toEqual(["granted", "grant_ended"]);
  });
});
