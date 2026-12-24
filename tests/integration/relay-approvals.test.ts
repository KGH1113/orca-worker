/** From a caller that has to ask, through the owner's button in the relay, to orca. */
import { afterAll, describe, expect, test } from "bun:test";
import { type FakeRelay, fakeRelay, RELAY_TOKEN } from "../support/fake-relay.ts";
import {
  cleanup,
  credential,
  Harness,
  serverDocument,
  TOKEN,
  until,
  writeConfig,
} from "../support/harness.ts";

afterAll(cleanup);

const create = (name: string) => ["worktree", "create", "--repo=id:repo-1", `--name=${name}`];

async function withRelay(body: (h: Harness, relay: FakeRelay) => Promise<void>) {
  const relay = fakeRelay();
  const h = await Harness.start({
    server: {
      relay: relay.settings,
      tokens: [{ ...credential("arlo", TOKEN), access: "ask" }],
    },
  });
  try {
    await body(h, relay);
    expect(h.everything()).not.toContain(RELAY_TOKEN);
  } finally {
    await h.stop();
    await relay.stop();
  }
}

/** Asks for a command and waits until the owner has it. */
async function ask(h: Harness, relay: FakeRelay, argv: string[]) {
  const response = await h.run(argv);
  expect(response.status).toBe(202);
  const id = response.json.pending as string;
  await until(() => relay.requests.some((one) => one.id === id), 8000, "the request");
  return relay.requests.find((one) => one.id === id) as (typeof relay.requests)[number];
}

const endedIs = (relay: FakeRelay, count: number) =>
  until(() => relay.ended.length === count, 8000, `${count} endings`);

const ran = (h: Harness) => h.orcaCalls().map((call) => call.argv);

describe("approvals through the relay", () => {
  test(
    "the button runs the command exactly once, even when pressed twice",
    () =>
      withRelay(async (h, relay) => {
        const request = await ask(h, relay, create("x"));
        expect(request).toMatchObject({
          requested_by: "arlo",
          title: "워크트리 만들기",
          can_grant: true,
        });
        expect(ran(h)).toEqual([]);
        h.behave({ sleep: 1 });
        relay.decide(request, "once");
        relay.decide(request, "once");
        await endedIs(relay, 1);
        await Bun.sleep(200);
        expect(ran(h)).toEqual([create("x")]);
        expect(relay.ended).toEqual([
          { id: request.id, expires_at: request.expires_at, outcome: "done", by: "discord" },
        ]);
        // A grant was not asked for.
        expect((await h.run(create("y"))).status).toBe(202);
      }),
    15_000,
  );

  test(
    "an hour grant lets the next command run at once, until strangers are read or it is over",
    () =>
      withRelay(async (h, relay) => {
        // Long before the request: the person is told, and their word covers it.
        relay.memberTextAt = Date.now() - 12 * 60_000;
        relay.decide(await ask(h, relay, create("x")), "hour");
        await endedIs(relay, 1);
        expect(relay.ended[0]).toMatchObject({ outcome: "done", granted: true });
        expect((await h.run(create("y"))).status).toBe(200);

        // Anything after that is news, however long ago it is by now.
        relay.memberTextAt = Date.now() - 11 * 60_000;
        const again = await ask(h, relay, create("z"));
        expect(ran(h)).toEqual([create("x"), create("y")]);

        relay.decide(again, "hour");
        await endedIs(relay, 2);
        expect((await h.run(create("z2"))).status).toBe(200);
        h.clockOffsetMs = 3_600_000;
        expect((await h.run(create("late"))).status).toBe(202);
      }),
    15_000,
  );

  test(
    "a relay cannot approve what it was told is not shown in full",
    () =>
      withRelay(async (h, relay) => {
        const long = [...create("x"), "--agent=claude", `--prompt=${"가".repeat(9000)}`];
        const request = await ask(h, relay, long);
        expect(request.complete).toBe(false);
        for (const decision of ["once", "hour"]) relay.decide(request, decision);
        await until(
          () => h.logs.some((line) => line.includes("not shown in full")),
          5000,
          "refusal",
        );
        expect(ran(h)).toEqual([]);
        expect(h.server.consent.list()).toEqual([]);
        // The dashboard shows all of it, so it can still be approved there.
        expect((await h.server.approvals.approve(request.id, "dashboard")).status).toBe("executed");
      }),
    15_000,
  );

  test("a word from before something was read is good for that one command", () =>
    withRelay(async (h, relay) => {
      const request = await ask(h, relay, create("x"));
      expect(request.can_grant).toBe(true);
      relay.memberTextAt = Date.now();
      relay.decide(request, "hour");
      await endedIs(relay, 1);
      expect(relay.ended[0]).toMatchObject({ outcome: "done", granted: false });
      expect((await h.run(create("y"))).status).toBe(202);
    }));

  test("while a stranger's text is worked on, only this request can be allowed", () =>
    withRelay(async (h, relay) => {
      relay.hold = "reading";
      const request = await ask(h, relay, create("x"));
      expect(request.can_grant).toBe(false);
      expect(request.fields[0]?.name).toBe("확인");
      expect(request.fields[0]?.value).toContain("지금 다른 사람의 글을 처리하고 있습니다");
    }));

  test("a grant goes when the caller is stopped, also when it does nothing", () =>
    withRelay(async (h, relay) => {
      relay.decide(await ask(h, relay, create("x")), "hour");
      await endedIs(relay, 1);
      expect(h.server.consent.list()).toHaveLength(1);
      relay.hold = "stopped";
      await until(() => h.server.consent.list().length === 0, 5000, "the grant to end");
      relay.hold = null;
      expect((await h.run(create("y"))).status).toBe(202);
      expect(h.auditEntries()).toContainEqual(
        expect.objectContaining({ event: "grant_ended", detail: "stopped" }),
      );
    }));

  test("a grant does not count while the relay cannot be asked", () =>
    withRelay(async (h, relay) => {
      relay.decide(await ask(h, relay, create("x")), "hour");
      await endedIs(relay, 1);
      await relay.stop();
      expect((await h.run(create("y"))).status).toBe(202);
      expect(ran(h)).toEqual([create("x")]);
    }));

  test(
    "a denial, a late decision, and decisions about something else run nothing",
    () =>
      withRelay(async (h, relay) => {
        const denied = await ask(h, relay, create("a"));
        relay.decide(denied, "deny");
        await endedIs(relay, 1);
        expect(relay.ended[0]).toMatchObject({ outcome: "denied", by: "discord" });

        const waiting = await ask(h, relay, create("b"));
        const stale = { id: waiting.id, expires_at: waiting.expires_at - 1 };
        relay.decide(stale, "once");
        relay.decide({ id: "do-ffff", expires_at: waiting.expires_at }, "hour");
        await endedIs(relay, 3);
        expect(relay.ended.slice(1)).toEqual([
          { ...stale, outcome: "dropped", by: null },
          { id: "do-ffff", expires_at: waiting.expires_at, outcome: "dropped", by: null },
        ]);
        expect(h.server.approvals.list().map((item) => item.id)).toEqual([waiting.id]);

        h.clockOffsetMs = 600_000;
        relay.decide(waiting, "once");
        await endedIs(relay, 4);
        expect(relay.ended[3]).toMatchObject({ id: waiting.id, outcome: "expired", by: null });
        expect(ran(h)).toEqual([]);
      }),
    20_000,
  );

  test("a decision made elsewhere is reported with who made it", () =>
    withRelay(async (h, relay) => {
      const request = await ask(h, relay, create("x"));
      h.server.approvals.deny(request.id, "dashboard");
      await endedIs(relay, 1);
      expect(relay.ended[0]).toMatchObject({ outcome: "denied", by: "dashboard" });
    }));

  test(
    "a relay that is down or confused only delays things",
    () =>
      withRelay(async (h, relay) => {
        await relay.stop();
        expect((await h.run(create("x"))).status).toBe(202);
        await Bun.sleep(100);
        relay.faults.approvals.push(503);
        relay.faults.decisions.push("garbage", 429);
        relay.faults.ended.push(503);
        relay.start();
        await until(() => relay.requests.length === 1, 12_000, "the request");
        relay.decide(relay.requests[0] as { id: string; expires_at: number }, "once");
        await until(() => relay.ended.length === 1, 15_000, "the ending");
        expect(ran(h)).toEqual([create("x")]);
      }),
    30_000,
  );

  test(
    "a command that takes long does not hold up the next decision",
    () =>
      withRelay(async (h, relay) => {
        const slow = await ask(h, relay, create("slow"));
        const quick = await ask(h, relay, [
          "worktree",
          "set",
          `--worktree=path:${h.l.worktree}`,
          "--unread",
        ]);
        h.behave({ commands: { "worktree create": { sleep: 6 } } });
        relay.decide(slow, "once");
        await until(() => ran(h).length === 1, 5000, "the slow command");
        relay.decide(quick, "once");
        await endedIs(relay, 1);
        expect(relay.ended[0]).toMatchObject({ id: quick.id, outcome: "done" });
        // The relay repeats the unfinished decision; that is no reason to ask again and again.
        const asked = relay.count("/orca/approvals/decisions");
        await Bun.sleep(1000);
        expect(relay.count("/orca/approvals/decisions") - asked).toBeLessThanOrEqual(1);
        await endedIs(relay, 2);
        expect(ran(h)).toHaveLength(2);
      }),
    20_000,
  );

  test(
    "an approval waits for the computer to come back and then runs once",
    () =>
      withRelay(async (h, relay) => {
        const request = await ask(h, relay, create("x"));
        await h.agent?.stop(0);
        await until(() => !h.server.gateway.connected, 3000, "disconnect");
        relay.decide(request, "once");
        await Bun.sleep(300);
        expect(relay.ended).toEqual([]);
        await h.startAgent();
        await endedIs(relay, 1);
        expect(relay.ended[0]).toMatchObject({ outcome: "done", by: "discord" });
        expect(ran(h)).toEqual([create("x")]);
      }),
    20_000,
  );

  test("stopping the server reports what was waiting as dropped, and asks nothing more", async () => {
    const relay = fakeRelay();
    const h = await Harness.start({
      server: { relay: relay.settings, tokens: [{ ...credential("arlo", TOKEN), access: "ask" }] },
    });
    const request = await ask(h, relay, create("x"));
    await h.stop();
    expect(relay.ended).toEqual([
      { id: request.id, expires_at: request.expires_at, outcome: "dropped", by: null },
    ]);
    // What was on its way when the server stopped may still arrive.
    await Bun.sleep(150);
    const hits = relay.hits.length;
    await Bun.sleep(300);
    expect(relay.hits).toHaveLength(hits);
    await relay.stop();
  });

  test("a reload that takes the relay away turns it off", () =>
    withRelay(async (h, relay) => {
      writeConfig(
        h.configFile,
        serverDocument(h.l, { tokens: [{ ...credential("arlo", TOKEN), access: "ask" }] }),
      );
      expect(h.server.reload().ok).toBe(true);
      expect((await h.run(create("x"))).status).toBe(202);
      await Bun.sleep(100);
      expect(relay.hits).toEqual([]);
    }));
});
