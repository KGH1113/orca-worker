/** How audit events read in the log and requests on their card. */
import { describe, expect, test } from "bun:test";
import { COMMANDS } from "../../src/domain/argv/command-table.ts";
import type { Activity } from "../../src/interfaces/dashboard/contract.ts";
import { logOf } from "../../web/lib/activity-log.ts";
import { flagValue, shellWords, worktreeName } from "../../web/lib/argv.ts";
import { explain, promptFor, wordingFor } from "../../web/lib/wording.ts";
import { at, event, rm } from "./support.ts";

const NOW = at(22, 12).getTime();
const create = (name: string, prompt: string) => [
  ...["worktree", "create", "--repo", "id:shop", "--name", name, "--prompt", prompt],
];
const linesOf = (activity: readonly Activity[], onScreen: readonly string[] = []) =>
  logOf(activity, new Set(onScreen), NOW).flatMap(({ lines }) => lines);

describe("log", () => {
  test("a request is one line, and none while its card is on screen", () => {
    const activity = [
      event("approve", { argv: rm("old"), pending: "rm-1", exit: 0 }),
      event("denied", { argv: rm("keep"), pending: "rm-2" }),
      event("expired", { argv: rm("late"), pending: "rm-3" }),
      event("pending", { argv: rm("old"), pending: "rm-1" }),
      event("pending", { argv: rm("keep"), pending: "rm-2" }),
    ];
    expect(linesOf(activity)).toMatchObject([
      { action: "remove", subject: "old", ending: { text: "승인", tone: "person" } },
      { action: "remove", subject: "keep", ending: { text: "거부", tone: "person" } },
      { action: "remove", subject: "late", ending: { text: "만료", tone: "quiet" } },
    ]);
    expect(linesOf(activity, ["rm-1", "rm-3"]).map(({ subject }) => subject)).toEqual(["keep"]);
  });

  test("lookups and equal failures in a row become one line with every command", () => {
    const show = ["worktree", "show", "--worktree", "path:/w/shop/a"];
    const failed = { argv: create("a", "x"), outcome: "orca unavailable" };
    const lines = linesOf([
      event("run", { argv: ["worktree", "list"], exit: 0 }),
      event("run", { argv: show, exit: 0 }),
      event("run", failed),
      event("run", failed),
      event("run", { ...failed, outcome: "agent busy" }),
    ]);
    expect(lines).toMatchObject([
      { action: "lookup", subject: "", note: "", times: 2, commands: [["worktree", "list"], show] },
      { action: "create", subject: "a", times: 2, ending: { text: "실패" } },
      { action: "create", subject: "a", times: 1, ending: { text: "실패" } },
    ]);
  });

  test("what an agent was told is quoted from the command", () => {
    const launch = ["agent", "launch", "--worktree", "path:/w/shop/a", "--agent", "claude"];
    const lines = linesOf([
      event("run", { argv: ["agent", "send", "--id", "1", "--text", "계속해줘"], exit: 0 }),
      event("run", { argv: [...launch, "--prompt", "고쳐줘"], exit: 0 }),
    ]);
    expect(lines).toMatchObject([
      { action: "input", note: "계속해줘" },
      { action: "run", subject: "a", note: "고쳐줘" },
    ]);
  });

  test("board changes say what changed; an agent that needs longer has not failed", () => {
    const set = (...flags: string[]) =>
      event("run", {
        argv: ["worktree", "set", "--worktree", "path:/w/shop/a", ...flags],
        exit: 0,
      });
    const wait = ["agent", "wait", "--request-id", "r1", "--timeout", "60", "--json"];
    const lines = linesOf([
      set("--workspace-status", "in-review"),
      set("--workspace-status=qa", "--comment", "리뷰 부탁"),
      set("--unread"),
      set("--pr", "12"),
      event("run", { argv: wait, exit: 2, outcome: "ran" }),
      event("run", { argv: wait, exit: 1, outcome: "ran" }),
      event("run", { argv: ["repo", "list", "--json"], outcome: "unexpected output" }),
    ]);
    expect(lines).toMatchObject([
      { action: "edit", subject: "a", note: "검토 중으로 옮김", ending: null },
      { action: "edit", subject: "a", note: "리뷰 부탁" },
      { action: "edit", subject: "a", note: "안 읽음으로 표시" },
      { action: "edit", subject: "a", note: "정보 변경" },
      { action: "lookup", note: "에이전트의 답을 기다림", ending: null },
      { action: "lookup", ending: { text: "실패" } },
      { action: "lookup", note: "Orca의 답을 알아볼 수 없음", ending: { text: "실패" } },
    ]);
  });

  test("an allowance, its end and a decision from Discord say who made them", () => {
    const argv = ["agent", "send", "--id", "1", "--text", "계속"];
    const lines = linesOf([
      event("granted", { actor: "dashboard" }),
      event("granted", { actor: "discord", tokenLabel: "chat", outcome: "day" }),
      event("grant_ended", { actor: "discord" }),
      event("grant_ended", { tokenLabel: "chat", outcome: "read messages from others" }),
      event("grant_ended", { tokenLabel: "arlo", outcome: "stopped" }),
      event("approve", { argv, pending: "do-1", actor: "discord", exit: 0 }),
      event("denied", { argv, pending: "do-2", actor: "discord" }),
      event("approve", { argv, pending: "do-3", actor: "dashboard", exit: 0 }),
    ]);
    expect(lines).toMatchObject([
      { action: "grant", note: "1시간 동안 묻지 않고 실행", ending: { text: "대시보드" } },
      { action: "grant", note: "chat 길어도 하루 동안 묻지 않고 실행" },
      { action: "ungrant", ending: { text: "Discord" } },
      { action: "ungrant", ending: { text: "다른 글 읽음" } },
      { action: "ungrant", ending: { text: "멈춤" } },
      { action: "input", note: "계속", ending: { text: "Discord 승인", tone: "person" } },
      { action: "input", ending: { text: "Discord 거부", tone: "person" } },
      { action: "input", ending: { text: "승인" } },
    ]);
  });

  test("every command a caller may run has words of its own", () => {
    for (const command of [...Object.keys(COMMANDS), "help", "help agent send"]) {
      const [line] = linesOf([event("run", { argv: command.split(" "), exit: 0 })]);
      expect(line?.subject).not.toBe(command);
    }
  });

  test("a line keeps its key while more lookups join it", () => {
    const first = event("run", { argv: ["status"], exit: 0 });
    const second = event("run", { argv: ["status"], exit: 0 });
    expect(linesOf([second, first])[0]?.key).toBe(linesOf([first])[0]?.key as number);
  });

  test("trouble says what happened; what may have run is not called a failure", () => {
    const argv = rm("old");
    const lines = linesOf([
      event("approve", { argv, pending: "rm-1", outcome: "result lost" }),
      event("approve", { argv, pending: "rm-2", exit: 1, outcome: "ran" }),
      event("late_result", { argv, pending: "rm-3", exit: 0, outcome: "ran" }),
      event("late_result", { argv, pending: "rm-4", outcome: "expired" }),
      event("denied", { argv, pending: "rm-5", outcome: "repo id not in allowlist" }),
      event("rejected", { argv: [...argv, "--force"], outcome: "--force" }),
      event("rejected", { outcome: "unauthorized" }),
    ]);
    expect(lines).toMatchObject([
      {
        subject: "old",
        note: "실행 중에 연결이 끊김",
        ending: { text: "미확인", tone: "unclear" },
      },
      { subject: "old", note: "종료 코드 1", ending: { text: "실패", tone: "bad" } },
      { subject: "old", note: "", ending: { text: "승인" } },
      { subject: "old", note: "", ending: { text: "실행 안 됨", tone: "quiet" } },
      { subject: "old", note: "허용하지 않은 저장소", ending: { text: "차단", tone: "bad" } },
      { subject: "old", note: "쓸 수 없는 플래그 --force", ending: { text: "차단" } },
      { action: "access", note: "맞지 않는 토큰", ending: { text: "차단" } },
    ]);
  });

  test("days are labelled the way people call them", () => {
    const on = (day: number) => event("agent_connect", { at: at(day, 9).toISOString() });
    const days = logOf([on(22), on(21), on(21), on(3)], new Set(), NOW);
    expect(days.map(({ label }) => label)).toEqual(["오늘", "어제", "12월 3일"]);
    expect(days.map(({ lines }) => lines.length)).toEqual([1, 2, 1]);
  });
});

describe("card", () => {
  test("a removal says what goes and what stays, depending on its flags", () => {
    const effectsOf = (...flags: string[]) =>
      Object.fromEntries(wordingFor(rm("old", ...flags)).effects);
    expect(wordingFor(rm("old"))).toMatchObject({ action: "워크트리 삭제", name: "old" });
    expect(effectsOf()).toEqual({
      "지우는 것": "작업 폴더, 터미널, 에이전트",
      "남는 것": "브랜치와 커밋",
      "커밋 안 한 변경": "있으면 지우지 않음",
    });
    expect(effectsOf("--delete-branch", "--run-hooks")).toMatchObject({
      "먼저 실행": "저장소의 archive 스크립트",
      "지우는 것": "작업 폴더, 터미널, 에이전트, 병합된 브랜치",
      "남는 것": "병합되지 않은 브랜치와 커밋",
    });
  });

  test("a command without its own text is named by itself", () => {
    expect(wordingFor(["repo", "prune", "--all"]).name).toBe("repo prune");
    expect(wordingFor(["worktree", "rm"]).name).toBe("worktree rm");
  });

  test("the prompt comes from the worktree's creation", () => {
    const log = [event("run", { argv: rm("a") }), event("run", { argv: create("a", "고쳐줘") })];
    expect(promptFor("a", log)).toBe("고쳐줘");
    expect(promptFor("b", log)).toBeUndefined();
  });

  test("refusals are explained; what has no translation is shown as it is", () => {
    expect(explain("flag not allowed for terminal send: --json")).toBe("쓸 수 없는 플래그 --json");
    expect(explain("flag not allowed for agent list: --all (allowed: --worktree, --json)")).toBe(
      "쓸 수 없는 플래그 --all",
    );
    expect(explain("--timeout: at most 85 with a time limit of 90 s")).toBe(
      "제한 시간보다 긴 대기",
    );
    expect(explain("help: no command repo rm")).toBe("없는 명령 repo rm");
    expect(explain("worktree rm requires --worktree")).toBe("빠진 플래그 --worktree");
    expect(explain("--worktree: path outside repo allowlist")).toBe("허용한 저장소 밖의 경로");
    expect(explain("--terminal: no such terminal")).toBe("없는 터미널");
    expect(explain("--id: no such agent")).toBe("없는 에이전트");
    expect(explain("--name: invalid value")).toBe("잘못 쓴 플래그 --name");
    expect(explain("worktree: allowed subcommands are list, show")).toBe(
      "허용하지 않는 명령 worktree",
    );
    expect(explain("something new")).toBe("something new");
  });
});

test("arguments are read and quoted the way a shell would", () => {
  expect(worktreeName(rm("fix-login"))).toBe("fix-login");
  expect(worktreeName(["worktree", "rm", "--worktree=id:ab::/w/shop/x/"])).toBe("x");
  expect(worktreeName(["status"])).toBeUndefined();
  expect(flagValue(["a", "--name=b=c"], "--name")).toBe("b=c");
  expect(shellWords(["--text", "it's", "", "a/b"])).toEqual(["--text", "'it'\\''s'", "''", "a/b"]);
});
