/** What a card says about a request a person has to decide, so that nothing is approved unseen. */
import { describe, expect, test } from "bun:test";
import { reads } from "../../src/domain/access.ts";
import {
  COMMANDS,
  type CommandKey,
  type CommandSpec,
  isGated,
} from "../../src/domain/argv/command-table.ts";
import type { PendingView } from "../../src/interfaces/dashboard/contract.ts";
import { flagsOf } from "../../web/lib/argv.ts";
import { reveal, revealed } from "../../web/lib/hidden.ts";
import { countdown, until } from "../../web/lib/time.ts";
import {
  GRANTS,
  readWarning,
  subjectParticle,
  type Wording,
  wordingFor,
} from "../../web/lib/wording.ts";
import { pendingView, rm } from "./support.ts";

const ACTING = (Object.keys(COMMANDS) as CommandKey[]).filter(
  (key) => !reads(key) && !isGated(key),
);
const shown = ({ name, summary, effects, texts }: Wording) =>
  JSON.stringify([name, summary, effects, texts]);

describe("card of an acting command", () => {
  test("every one of them has words of its own", () => {
    for (const command of ACTING) {
      const wording = wordingFor(command.split(" "));
      expect(wording.action).not.toBe("명령 실행");
      expect(wording.summary).not.toBe(command);
      expect(wording.approve).toBe("이번만 허용");
    }
  });

  test("every flag that changes what happens can be read on it", () => {
    for (const command of ACTING) {
      const words = command.split(" ");
      const spec: CommandSpec = COMMANDS[command];
      for (const [flag, kind] of Object.entries(spec.flags)) {
        if (flag === "--json") continue;
        if (kind === "bool") {
          expect(shown(wordingFor([...words, flag]))).not.toBe(shown(wordingFor(words)));
        } else {
          const value = `value-of-${flag.slice(2)}`;
          // With the place known, so that it cannot stand in for the flag.
          expect(shown(wordingFor([...words, flag, value], "shop"))).toContain(value);
          expect(shown(wordingFor([...words, `${flag}=${value}`]))).toContain(value);
        }
      }
    }
  });

  test("a flag or command the page has no words for is shown as it is", () => {
    const later = wordingFor(["agent", "send", "--id", "a1", "--urgent", "--mode", "yolo"]);
    expect(later.effects).toEqual([
      ["--urgent", "켜짐"],
      ["--mode", "yolo"],
    ]);
    expect(wordingFor(["repo", "add", "--path", "/tmp/x"])).toMatchObject({
      action: "명령 실행",
      name: "repo add",
      effects: [["--path", "/tmp/x"]],
    });
  });

  test("a new worktree says where, who works on it, and the whole prompt", () => {
    const prompt = "첫 줄\n\n둘째 줄";
    const argv = [
      ...["worktree", "create", "--repo", "id:3f2a", "--name", "fix-43", "--agent", "claude"],
      ...["--model", "opus", "--surface", "chat", "--prompt", prompt, "--json"],
    ];
    expect(wordingFor(argv, "shop")).toMatchObject({
      name: "fix-43",
      summary: "새 워크트리를 만들고 에이전트를 시작합니다",
      effects: [
        ["위치", "shop"],
        ["에이전트", "claude"],
        ["모델", "opus"],
        ["여는 곳", "채팅"],
      ],
      texts: [["프롬프트", prompt]],
    });
    expect(wordingFor(argv).effects[0]).toEqual(["저장소", "id:3f2a"]);
  });

  test("what goes to a terminal or agent is headed by where it is, else by its id", () => {
    const send = ["agent", "send", "--id", "a1", "--text", "계속해 주세요"];
    expect(wordingFor(send, "shop / fix-43")).toMatchObject({
      name: "shop / fix-43",
      effects: [["에이전트 세션", "a1"]],
      texts: [["보낼 내용", "계속해 주세요"]],
    });
    expect(wordingFor(send)).toMatchObject({ name: "a1", effects: [] });
    const close = ["terminal", "close", "--terminal", "t1", "--worktree", "path:/w/shop/b"];
    expect(wordingFor(close, "shop / a").effects).toContainEqual(["워크트리", "path:/w/shop/b"]);
  });

  test("keys pressed in a terminal are said in words", () => {
    const send = (...flags: string[]) => ["terminal", "send", "--terminal", "t1", ...flags];
    expect(wordingFor(send("--text", "y", "--enter")).summary).toBe(
      "터미널에 입력하고 Enter를 누릅니다",
    );
    expect(wordingFor(send("--interrupt")).summary).toBe("터미널에서 하던 일을 중단시킵니다");
    expect(wordingFor(send("--text", "y")).summary).toBe("터미널에 입력만 합니다");
  });

  test("an emptied note or a removed link is said, not left blank", () => {
    const set = ["worktree", "set", "--worktree", "path:/w/shop/a", "--comment=", "--pr", "null"];
    expect(wordingFor(set)).toMatchObject({
      name: "a",
      effects: [
        ["메모", "지움"],
        ["GitHub PR", "연결을 끊음"],
      ],
    });
  });

  test("flags are read the way the server reads them", () => {
    expect(flagsOf(["terminal", "send", "--text=--enter", "--enter", "--terminal", "t"])).toEqual([
      ["--text", "--enter"],
      ["--enter", true],
      ["--terminal", "t"],
    ]);
  });
});

describe("characters that would not be seen", () => {
  test("direction changes and invisible characters are written out", () => {
    expect(revealed("a\u202Eb\u200Bc\u3164d\u00A0e\u{E0041}f\u0007g\rh")).toBe(
      "a[U+202E]b[U+200B]c[U+3164]d[U+00A0]e[U+E0041]f[U+0007]g[U+000D]h",
    );
    expect(reveal("x\u2066")).toEqual(["x", { code: "U+2066" }]);
  });

  test("line breaks, tabs and ordinary emoji are left alone", () => {
    const plain = "한 줄\r\n\t둘 ✔️ 👨‍👩‍👧 👍🏽";
    expect(revealed(plain)).toBe(plain.replace("\r\n", "\n"));
    // The same joiner between letters hides something.
    expect(revealed("rm\u200D-rf")).toBe("rm[U+200D]-rf");
  });
});

test("the particle after a name follows its last sound", () => {
  expect([subjectParticle("arlo"), subjectParticle("알로"), subjectParticle("영민")]).toEqual([
    "가",
    "가",
    "이",
  ]);
});

test("the second button and its time say how long a person's word lasts", () => {
  expect(GRANTS.hour.button).toBe("1시간 허용");
  expect(GRANTS.day).toMatchObject({ button: "계속 허용", means: expect.stringContaining("하루") });
  expect([countdown(59), countdown(3600), countdown(83_100)]).toEqual([
    "0:59",
    "60:00",
    "23시간 5분",
  ]);
  const noon = new Date(2026, 11, 24, 12).getTime();
  expect(until(noon + 3_600_000, noon)).toBe("13:00");
  expect(until(noon + 24 * 3_600_000, noon)).toBe("내일 12:00");
});

test("a card warns when the caller had just read text from others", () => {
  const warn = (at: string | null, rest: Partial<PendingView> = {}) =>
    readWarning(
      pendingView("do-0001", {
        argv: ["agent", "send", "--id=a", "--text=x"],
        createdAt: "2026-12-24T12:00:00Z",
        grant: "day",
        read: { at, hold: null },
        ...rest,
      }),
    );
  expect(warn(null)).toBeNull();
  expect(warn("2026-12-24T11:57:00Z")).toBe(
    "이 요청을 보내기 3분 전에 다른 사람의 글을 읽었습니다. 직접 시킨 일이 맞는지 확인하세요.",
  );
  expect(warn("2026-12-24T12:00:01Z")).toContain("바로 전에");
  expect(warn("2026-12-24T09:00:00Z")).toContain("3시간 전에");
  expect(warn("2026-12-23T11:00:00Z")).toContain("25시간 전에");
  expect(warn("2026-12-04T12:00:00Z")).toContain("20일 전에");
  expect(warn(null, { read: undefined, grant: null })).toContain("확인하지 못했습니다");
  const reading = { read: { at: null, hold: "reading" }, grant: null } as const;
  expect(warn(null, reading)).toContain("지금 다른 사람의 글을 처리하고 있습니다.");
  const stopped = { read: { at: null, hold: "stopped" }, grant: null } as const;
  expect(warn(null, stopped)).toContain("지금 멈춰 둔 상태입니다.");

  const only = "그래서 이번만 허용할 수 있습니다";
  expect(warn(null, reading)).toContain(only);
  expect(warn("2026-12-24T11:57:00Z", { grant: null })).toContain(only);
  // These are asked about every time, whatever was read.
  for (const argv of [rm("x"), ["terminal", "send", "--terminal=t", "--text=x"]]) {
    expect(warn(null, { ...reading, argv })).not.toContain(only);
  }
});
