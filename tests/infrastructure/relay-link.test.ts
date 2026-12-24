/** The link to the relay on its own, and what the relay is given to show a person. */
import { afterEach, describe, expect, test } from "bun:test";
import type { RelaySettings } from "../../src/application/server/settings.ts";
import { reads } from "../../src/domain/access.ts";
import type { PendingApproval } from "../../src/domain/approval.ts";
import {
  COMMANDS,
  type CommandKey,
  type CommandSpec,
} from "../../src/domain/argv/command-table.ts";
import { HOLDS, type Hold, NEVER_EXPOSED } from "../../src/domain/exposure.ts";
import { LineLogger } from "../../src/infrastructure/logging/line-logger.ts";
import { SecretRedactor } from "../../src/infrastructure/logging/secret-redactor.ts";
import { requestText } from "../../src/infrastructure/notifications/request-text.ts";
import { RelayLink, relaySecrets } from "../../src/infrastructure/relay/relay-link.ts";
import { type FakeRelay, fakeRelay, RELAY_TOKEN } from "../support/fake-relay.ts";
import { until } from "../support/harness.ts";

const running: { link: RelayLink; relay: FakeRelay }[] = [];
afterEach(async () => {
  for (const { link, relay } of running.splice(0)) {
    await link.stop(100);
    await relay.stop();
  }
});

function setup() {
  const relay = fakeRelay();
  const logs: string[] = [];
  const clock = { now: Date.now() };
  const state: { settings: RelaySettings | null } = { settings: relay.settings };
  const link = new RelayLink({
    settings: () => state.settings,
    now: () => clock.now,
    logger: new LineLogger(new SecretRedactor(() => relaySecrets(state.settings)), (line) =>
      logs.push(line),
    ),
    timings: { exposureMs: 100, attemptMs: 200, retryDelaysMs: [5, 10, 20], pollGapMs: 20 },
  });
  running.push({ link, relay });
  return { relay, link, logs, clock, state };
}

function request(argv: string[], place: string | null = null): PendingApproval {
  return {
    id: "do-0001",
    argv,
    place,
    read: NEVER_EXPOSED,
    grant: "hour",
    epoch: 0,
    requestedBy: "arlo",
    requestedTimeoutS: null,
    createdAt: Date.now(),
    expiresAt: Date.now() + 600_000,
  };
}

const SEND = ["agent", "send", "--id", "agent-1", "--text", "고쳐 주세요"];

describe("exposure", () => {
  test("is what the relay says, and unknown when it says nothing clear", async () => {
    const { relay, link } = setup();
    expect(await link.last()).toEqual(NEVER_EXPOSED);
    const at = 1_790_000_000_000;
    relay.memberTextAt = at;
    expect(await link.last()).toEqual({ ...NEVER_EXPOSED, at });
    relay.stoppedAt = at + 1;
    for (const hold of HOLDS) {
      relay.hold = hold;
      expect(await link.last()).toEqual({ at, stoppedAt: at + 1, hold });
    }
    // Left out by an earlier relay, or said by a later one: better to ask than to guess.
    for (const [part, odd] of [
      ["hold", [undefined, "resting", true, 1, {}]],
      ["memberTextAt", [undefined, "yesterday", {}, 1.5, true]],
      ["stoppedAt", [undefined, "yesterday", {}, 1.5, true]],
    ] as const) {
      for (const value of odd) {
        relay[part] = value;
        expect([part, value, await link.last()]).toEqual([part, value, undefined]);
      }
      relay[part] = null;
    }
    expect(await link.last()).toEqual(NEVER_EXPOSED);
  });

  test("is unknown when the relay is down, slow, stalls, fails or talks nonsense", async () => {
    const { relay, link } = setup();
    for (const fault of [503, 429, 401, "garbage", "hang", "stall"] as const) {
      relay.faults.exposure.push(fault);
      const startedAt = performance.now();
      expect(await link.last()).toBeUndefined();
      expect(performance.now() - startedAt).toBeLessThan(1000);
    }
    expect(await link.last()).toBeDefined();
    await relay.stop();
    expect(await link.last()).toBeUndefined();
  });

  test("an outage is logged once, and once more when there is another", async () => {
    const { relay, link, logs } = setup();
    for (const _ of [1, 2]) {
      relay.faults.exposure.push(503, 503, 503);
      for (let i = 0; i < 4; i += 1) await link.last();
    }
    expect(
      logs.filter((line) => line.includes("cannot tell what the caller has read")),
    ).toHaveLength(2);
  });

  test("is asked every time", async () => {
    const { relay, link } = setup();
    await link.last();
    await link.last();
    expect(relay.count("/orca/exposure")).toBe(2);
  });
});

describe("delivery", () => {
  test("a request is sent with what a person has to know, and the token", async () => {
    const { relay, link } = setup();
    const item = request(SEND, "shop / fix-43");
    link.waiting(item);
    await until(() => relay.requests.length === 1);
    expect(relay.requests[0]).toEqual({
      id: "do-0001",
      requested_by: "arlo",
      title: "에이전트에게 메시지 보내기",
      fields: [
        { name: "위치", value: "shop / fix-43" },
        { name: "에이전트 ID", value: "agent-1" },
        { name: "보낼 글", value: "고쳐 주세요" },
      ],
      expires_at: item.expiresAt,
      can_grant: true,
      complete: true,
    });
    expect(relay.hits[0]?.authorization).toBe(`Bearer ${RELAY_TOKEN}`);
  });

  test("a longer grant is named, so that the button can say so", async () => {
    const { relay, link } = setup();
    link.waiting({ ...request(SEND), grant: "day" });
    link.waiting({ ...request(SEND), id: "do-0002", grant: null });
    await until(() => relay.requests.length === 2);
    const byId = Object.fromEntries(relay.requests.map((one) => [one.id, one]));
    expect(byId["do-0001"]).toMatchObject({ can_grant: true, grant_length: "day" });
    expect(byId["do-0002"]).toMatchObject({ can_grant: false });
    expect(byId["do-0002"]).not.toHaveProperty("grant_length");
  });

  test("503 and nonsense are tried again; 409 is not", async () => {
    const busy = setup();
    busy.relay.faults.approvals.push(503, "garbage", "hang");
    busy.link.waiting(request(SEND));
    await until(() => busy.relay.requests.length === 1, 3000);
    expect(busy.relay.count("/orca/approvals")).toBe(4);

    const taken = setup();
    taken.relay.faults.approvals.push(409);
    taken.link.waiting(request(SEND));
    await until(() => taken.logs.some((line) => line.includes("HTTP 409")));
    await Bun.sleep(60);
    expect(taken.relay.count("/orca/approvals")).toBe(1);
  });

  test("the ending never overtakes the request, and is tried again as well", async () => {
    const { relay, link } = setup();
    relay.faults.approvals.push("hang");
    relay.faults.ended.push(503, 503);
    const item = request(SEND);
    link.waiting(item);
    link.ended(item, { kind: "denied", approver: "dashboard" });
    await until(() => relay.ended.length === 1, 3000);
    expect(relay.ended).toEqual([
      { id: item.id, expires_at: item.expiresAt, outcome: "denied", by: "dashboard" },
    ]);
    expect(relay.hits.filter((hit) => hit.method === "POST").at(0)?.path).toBe("/orca/approvals");
    expect(relay.count("/orca/approvals/ended")).toBe(3);
  });

  test("the ending says whether the longer permission was given, if there was a word", async () => {
    const { relay, link } = setup();
    const endings = [
      { kind: "done", approver: "discord" },
      { kind: "done", approver: "discord", granted: true },
      { kind: "unclear", approver: "discord", granted: false },
    ] as const;
    for (const [i, ending] of endings.entries()) {
      link.ended({ ...request(SEND), id: `do-000${i}` }, ending);
    }
    await until(() => relay.ended.length === 3);
    const byId = Object.fromEntries(relay.ended.map((one) => [one.id, one]));
    expect(byId["do-0000"]).not.toHaveProperty("granted");
    expect(byId["do-0001"]).toMatchObject({ outcome: "done", granted: true });
    expect(byId["do-0002"]).toMatchObject({ outcome: "unclear", granted: false });
  });

  test("nothing is asked while nothing waits, nor without a relay", async () => {
    const { relay, link, state } = setup();
    link.start({ list: () => [], approve: unused, deny: unused });
    await Bun.sleep(50);
    expect(relay.hits).toEqual([]);

    const item = request(SEND);
    link.waiting(item);
    await until(() => relay.count("/orca/approvals/decisions") === 1);
    link.ended(item, { kind: "expired" });
    await until(() => relay.ended.length === 1);
    const asked = relay.hits.length;
    await Bun.sleep(80);
    expect(relay.hits).toHaveLength(asked);

    state.settings = null;
    link.waiting(item);
    link.ended(item, { kind: "expired" });
    expect(await link.last()).toEqual(NEVER_EXPOSED);
    await Bun.sleep(50);
    expect(relay.hits).toHaveLength(asked);
  });

  test("the token stays out of the log", async () => {
    const { relay, link, logs } = setup();
    relay.faults.approvals.push(401);
    link.waiting(request(SEND));
    await until(() => logs.length > 0);
    await relay.stop();
    await link.last();
    expect(logs.join("")).not.toContain(RELAY_TOKEN);
  });
});

function unused(): never {
  throw new Error("not expected");
}

describe("what a person reads", () => {
  const acting = (Object.keys(COMMANDS) as CommandKey[]).filter((key) => !reads(key));
  const fieldsOf = (argv: string[], place: string | null = null) =>
    Object.fromEntries(requestText(request(argv, place)).fields.map((f) => [f.name, f.value]));

  /** A valid value that can be found again in the text. */
  function sample(kind: CommandSpec["flags"][string]): string {
    if (typeof kind !== "string") return kind[0] as string;
    if (kind === "worktree") return "path:/w/zz-77";
    if (kind === "repo") return "id:zz-77";
    return kind === "link" || kind === "number" ? "777" : "zz-77";
  }

  function argvOf(key: CommandKey, flags: readonly string[]): string[] {
    const spec: CommandSpec = COMMANDS[key];
    return [
      ...key.split(" "),
      ...flags.flatMap((flag) => {
        const kind = spec.flags[flag] ?? "bool";
        return kind === "bool" ? [flag] : [flag, sample(kind)];
      }),
    ];
  }

  const textOf = (key: CommandKey, flags: ReadonlySet<string>) =>
    JSON.stringify(requestText(request(argvOf(key, [...flags]))).fields);

  test("no flag of a command that acts is left out", () => {
    for (const key of acting) {
      const spec: CommandSpec = COMMANDS[key];
      for (const [flag, kind] of Object.entries(spec.flags)) {
        if (flag === "--json") continue;
        // A required group needs one of its flags, another one than `flag` where there is a choice.
        const needed = (spec.required ?? []).map(
          (group) => group.find((other) => other !== flag) ?? flag,
        );
        const shown = textOf(key, new Set([...needed, flag]));
        if (kind !== "bool") {
          const value = sample(kind).replace(/^path:\/|^id:/, "");
          expect([key, flag, shown]).toEqual([key, flag, expect.stringContaining(value)]);
        }
        if (needed.includes(flag)) continue;
        expect([key, flag, shown === textOf(key, new Set(needed))]).toEqual([key, flag, false]);
      }
    }
  });

  test("every command that acts has a Korean title, and fields the relay accepts", () => {
    for (const key of acting) {
      const spec: CommandSpec = COMMANDS[key];
      const argv = argvOf(key, Object.keys(spec.flags));
      for (const place of [null, "shop / fix-43"]) {
        const { title, fields } = requestText(request(argv, place));
        expect(title).toMatch(/^[가-힣A-Z ]+$/);
        expect(title.length).toBeLessThanOrEqual(100);
        expect(fields.length).toBeLessThanOrEqual(8);
        for (const { name, value } of fields) {
          expect(name.length).toBeLessThanOrEqual(50);
          expect(value.trim().length).toBeGreaterThan(0);
          expect(value.length).toBeLessThanOrEqual(1000);
        }
      }
    }
  });

  test("an agent in a new worktree: where, which agent and model, the prompt and the switches", () => {
    const argv = ["worktree", "create", "--repo=id:r1", "--name=fix", "--agent=claude"];
    argv.push("--model=opus", "--prompt=43번을 고쳐 주세요", "--setup=run", "--run-hooks");
    expect(requestText(request(argv, "Element")).title).toBe("새 워크트리에서 에이전트 시작");
    expect(fieldsOf(argv, "Element")).toEqual({
      위치: "Element",
      이름: "fix",
      에이전트: "claude · 모델 opus",
      "보낼 글": "43번을 고쳐 주세요",
      "실행 옵션": "설정 스크립트: 실행합니다 (run)\n저장소의 훅 스크립트를 실행합니다",
    });
    expect(requestText(request(argv.slice(0, 4))).title).toBe("워크트리 만들기");
  });

  test("a request that follows strangers' text says so first", () => {
    const createdAt = Date.now();
    const first = (at: number | null, change: Partial<PendingApproval> = {}) => {
      const read = { ...NEVER_EXPOSED, at };
      const item = { ...request(SEND), createdAt, read, ...change };
      const [field] = requestText(item).fields;
      return field?.name === "확인" ? field.value : null;
    };
    expect(first(null)).toBeNull();
    expect(first(createdAt - 200_000)).toBe(
      "이 요청을 보내기 3분 전에 다른 사람의 글을 읽었습니다. 직접 시킨 일이 맞는지 확인하세요.",
    );
    // The relay's clock may be a little ahead.
    expect(first(createdAt + 5)).toContain("바로 전에");
    expect(first(createdAt - 3 * 3_600_000)).toContain("3시간 전에");
    // A caller that was talked into something would only have to wait until nobody mentions it.
    expect(first(createdAt - 25 * 3_600_000)).toContain("25시간 전에");
    expect(first(createdAt - 30 * 24 * 3_600_000)).toContain("30일 전에");
    const held = (hold: Hold) => ({ read: { ...NEVER_EXPOSED, hold }, grant: null });
    expect(first(null, held("reading"))).toContain("지금 다른 사람의 글을 처리하고 있습니다.");
    expect(first(null, held("stopped"))).toContain("지금 멈춰 둔 상태입니다.");
    expect(first(null, { read: undefined, grant: null })).toContain("확인하지 못했습니다");
  });

  test("the warning says why only once is possible, unless it always is", () => {
    const only = "그래서 이번만 허용할 수 있습니다";
    const text = (argv: string[], grant: PendingApproval["grant"]) =>
      requestText({ ...request(argv), read: { ...NEVER_EXPOSED, at: Date.now() }, grant }).fields[0]
        ?.value;
    expect(text(SEND, null)).toContain(only);
    expect(text(SEND, "hour")).not.toContain(only);
    expect(text(["terminal", "send", "--terminal=t1", "--text=ls"], null)).not.toContain(only);
  });

  test("a warning takes no room from a text that fills the message", () => {
    // The place, the agent, the warning and five pages are all that fits.
    const text = "가".repeat(4500);
    const item = { ...request(["agent", "send", "--id", "a", "--text", text], "shop / fix") };
    for (const at of [null, Date.now()]) {
      const { fields, complete } = requestText({ ...item, read: { ...NEVER_EXPOSED, at } });
      expect(complete).toBe(true);
      const parts = fields.filter(({ name }) => name.startsWith("보낼 글"));
      expect(parts.map(({ value }) => value).join("")).toBe(text);
    }
  });

  test("a long text is shown in full, in several fields", () => {
    const text = Array.from({ length: 350 }, (_, i) => `${i}번 줄 🙂`).join("\n");
    const { fields, complete } = requestText(
      request(["agent", "send", "--id", "a", "--text", text]),
    );
    const parts = fields.filter(({ name }) => name.startsWith("보낼 글"));
    expect(parts.map(({ name }) => name)[0]).toBe(`보낼 글 (1/${parts.length})`);
    expect(parts.map(({ value }) => value).join("")).toBe(text);
    expect(complete).toBe(true);
  });

  test("a text too long for a message says how much is missing, and is not complete", () => {
    const text = "가".repeat(9000);
    const { fields, complete } = requestText(
      request(["agent", "send", "--id", "a", "--text", text]),
    );
    expect(fields.length).toBeLessThanOrEqual(8);
    expect(Math.max(...fields.map(({ value }) => value.length))).toBeLessThanOrEqual(1000);
    const shown = fields.filter(({ name }) => name.startsWith("보낼 글")).map(({ value }) => value);
    const hidden = Number(shown.at(-1)?.match(/뒤의 (\d+)자/)?.[1]);
    expect(shown.join("").indexOf("\n…(잘림")).toBe(9000 - hidden);
    expect(complete).toBe(false);
  });

  test("nothing hides in a text: no invisible character, no empty page, no silent Enter", () => {
    const shown = (text: string, ...argv: string[]) =>
      requestText(request([...argv, `--text=${text}`]))
        .fields.map(({ value }) => value)
        .join("\n");
    const say = ["agent", "send", "--id=a"];
    expect(shown("안전\u202Egnp.exe\u200B👩‍💻", ...say)).toContain(
      "안전[U+202E]gnp.exe[U+200B]👩‍💻",
    );
    const page = shown(`ls${"\n".repeat(900)}rm -rf ~`, ...say);
    expect(page).toContain("ls\n⋯ 빈 줄 899개 ⋯\nrm -rf ~");
    expect(shown(`ls${" ".repeat(5000)}; rm -rf ~`, ...say)).toContain(
      "ls ⋯ 공백 5000개 ⋯ ; rm -rf ~",
    );
    const type = ["terminal", "send", "--terminal=t1"];
    expect(shown("ls\nrm x", ...type)).toContain("줄바꿈마다 엔터가 눌립니다");
    expect(shown("ls", ...type)).not.toContain("엔터");
  });

  test("long values never push a later flag out of sight", () => {
    const long = "x".repeat(3000);
    const argv = ["worktree", "create", "--repo=id:r1", "--name=n", `--comment=${long}`];
    argv.push(`--issue=${long}`, "--reference=one", "--reference=two", "--no-parent");
    const rest = fieldsOf(argv)["그 밖의 옵션"] ?? "";
    expect(rest.length).toBeLessThanOrEqual(1000);
    expect(rest).toContain("--reference one, two");
    expect(rest).toContain("--no-parent");
  });

  test("a worktree named next to a terminal is not mistaken for where the terminal is", () => {
    const argv = ["terminal", "close", "--terminal=t1", "--worktree=path:/w/shop/other", "--all"];
    expect(fieldsOf(argv, "shop / wt1")).toEqual({
      위치: "shop / wt1",
      터미널: "t1",
      "지정한 워크트리": "shop/other",
      "실행 옵션": "워크트리의 터미널을 모두 닫습니다",
    });
  });
});
