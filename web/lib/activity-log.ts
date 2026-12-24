/** Turns audit events into log lines a person can read. */
import type { Activity } from "../../src/interfaces/dashboard/contract.ts";
import { commandOf, flagValue, worktreeName } from "./argv.ts";
import { dayLabel } from "./time.ts";
import { explain, failureText, isUnclear } from "./wording.ts";

/** What was done or asked for. */
export type Action =
  | "create"
  | "remove"
  | "input"
  | "interrupt"
  | "close"
  | "edit"
  | "lookup"
  | "run"
  | "login"
  | "connect"
  | "access"
  | "grant"
  | "ungrant"
  | "server";

/** How something ended, unless it simply worked. */
export interface Ending {
  readonly text: string;
  /** What ended it: a person's decision, a rule or a fault, nobody knows, nothing special. */
  readonly tone: "person" | "bad" | "unclear" | "quiet";
}

export interface LogLine {
  readonly key: number;
  readonly at: string;
  readonly action: Action;
  /** The name of what it was about: a worktree, a computer. */
  readonly subject: string;
  /** The prompt somebody wrote, or why it did not work. */
  readonly note: string;
  /** How often it happened in a row. */
  readonly times: number;
  readonly ending: Ending | null;
  /** The approval request it belongs to. */
  readonly pending: string | null;
  readonly commands: readonly (readonly string[])[];
}

export interface LogDay {
  readonly label: string;
  readonly lines: readonly LogLine[];
}

type Text = Pick<LogLine, "action"> & Partial<Pick<LogLine, "subject" | "note" | "ending">>;

const APPROVED: Ending = { text: "승인", tone: "person" };
const DENIED: Ending = { text: "거부", tone: "person" };
/** Said about a decision made away from this page and the command line. */
const elsewhere = (ending: Ending, actor: string | null): Ending =>
  actor === "discord" ? { ...ending, text: `Discord ${ending.text}` } : ending;
const APPROVERS: Readonly<Record<string, string>> = {
  dashboard: "대시보드",
  cli: "명령줄",
  discord: "Discord",
};
const BLOCKED: Ending = { text: "차단", tone: "bad" };
const FAILED: Ending = { text: "실패", tone: "bad" };
const UNCLEAR: Ending = { text: "미확인", tone: "unclear" };
const quiet = (text: string): Ending => ({ text, tone: "quiet" });

/**
 * One line per event, newest first. A request is one line however many events it had, and none
 * while it is still on screen. Lookups and repeated failures in a row become one line.
 */
export function logOf(
  activity: readonly Activity[],
  onScreen: ReadonlySet<string>,
  now: number,
): readonly LogDay[] {
  const days: { label: string; lines: LogLine[] }[] = [];
  const seen = new Set(onScreen);
  for (const entry of activity) {
    if (entry.pending && entry.event !== "rejected") {
      if (seen.has(entry.pending)) continue;
      seen.add(entry.pending);
    }
    const line = lineOf(entry);
    const label = dayLabel(entry.at, now);
    const day = days.at(-1);
    if (day?.label !== label) {
      days.push({ label, lines: [line] });
      continue;
    }
    const previous = day.lines.at(-1);
    if (previous && isRepeat(previous, line)) {
      day.lines[day.lines.length - 1] = {
        ...previous,
        // Stays the same while more of them come in on top.
        key: line.key,
        subject: previous.subject === line.subject ? line.subject : "",
        note: previous.note === line.note ? line.note : "",
        times: previous.times + 1,
        commands: [...previous.commands, ...line.commands],
      };
    } else {
      day.lines.push(line);
    }
  }
  return days;
}

function isRepeat(a: LogLine, b: LogLine): boolean {
  if (a.action !== b.action || a.ending?.text !== b.ending?.text) return false;
  if (a.action === "lookup" && !a.ending) return true;
  return a.ending?.tone === "bad" && a.subject === b.subject && a.note === b.note;
}

function lineOf(entry: Activity): LogLine {
  const { seq, at, argv, pending } = entry;
  return {
    key: seq,
    at,
    subject: "",
    note: "",
    times: 1,
    ending: null,
    pending,
    commands: argv ? [argv] : [],
    ...describe(entry),
  };
}

function describe(entry: Activity): Text {
  const { event, actor, outcome, argv, exit } = entry;
  const text: Text = argv ? describeCommand(argv) : { action: "access" };
  const reason = explain(outcome ?? "");
  switch (event) {
    case "run":
      return withResult(text, entry);
    case "approve":
      return exit === 0 ? { ...text, ending: elsewhere(APPROVED, actor) } : withResult(text, entry);
    case "late_result":
      return exit === null && !isUnclear(outcome)
        ? { ...text, ending: quiet("실행 안 됨") }
        : withResult({ ...text, ending: entry.pending ? APPROVED : null }, entry);
    case "granted":
      return {
        action: "grant",
        note: `${entry.tokenLabel ?? ""} ${outcome === "day" ? "길어도 하루" : "1시간"} 동안 묻지 않고 실행`.trim(),
        ending: quiet(APPROVERS[actor ?? ""] ?? ""),
      };
    case "grant_ended":
      return {
        action: "ungrant",
        note: `${entry.tokenLabel ?? ""} 묻지 않고 실행하기를 끝냄`.trim(),
        ending: quiet(APPROVERS[actor ?? ""] ?? (outcome === "stopped" ? "멈춤" : "다른 글 읽음")),
      };
    case "rejected":
      return { ...text, note: reason, ending: BLOCKED };
    case "denied":
      return outcome
        ? { ...text, note: reason, ending: BLOCKED }
        : { ...text, ending: elsewhere(DENIED, actor) };
    case "pending":
      return { ...text, ending: quiet("요청") };
    case "expired":
      return { ...text, ending: quiet("만료") };
    case "dropped":
      return { ...text, ending: quiet("취소") };
    case "dashboard_login":
      return {
        action: "login",
        subject: "대시보드",
        note: reason,
        ending: outcome ? FAILED : null,
      };
    case "agent_connect":
      return { action: "connect", subject: actor ?? "" };
    case "agent_disconnect":
      return { action: "connect", subject: actor ?? "", ending: quiet("끊김") };
    case "agent_rejected":
      return { action: "connect", subject: actor ?? "", ending: BLOCKED };
    case "health":
      return { action: "lookup", note: "서버 상태" };
    case "error":
      return { action: "server", note: reason, ending: { text: "오류", tone: "bad" } };
  }
}

/** Adds how a run ended to what it was. */
function withResult(text: Text, { argv, exit, outcome }: Activity): Text {
  if (exit === 0) return text;
  // The way orca says "not yet": the agent simply works longer than the caller wanted to wait.
  if (exit === 2 && argv && commandOf(argv) === "agent wait") return text;
  const unclear = exit === null && isUnclear(outcome);
  return { ...text, note: failureText(exit, outcome), ending: unclear ? UNCLEAR : FAILED };
}

function describeCommand(argv: readonly string[]): Text {
  const command = commandOf(argv);
  const name = worktreeName(argv) ?? "";
  switch (command) {
    case "worktree create":
      return {
        action: "create",
        subject: flagValue(argv, "--name") ?? "",
        note: flagValue(argv, "--prompt") ?? "",
      };
    case "worktree rm":
      return { action: "remove", subject: name };
    case "worktree set":
      return { action: "edit", subject: name, note: boardChange(argv) };
    case "terminal list":
      return { action: "lookup", subject: name, note: "터미널 목록" };
    case "terminal read":
      return { action: "lookup", note: "터미널 화면" };
    case "terminal wait":
      return { action: "lookup", note: "터미널이 끝나기를 기다림" };
    case "terminal send": {
      const text = flagValue(argv, "--text");
      if (!text && argv.includes("--interrupt")) {
        return { action: "interrupt", note: "하던 일을 멈추게 함" };
      }
      return { action: "input", note: text || "Enter" };
    }
    case "agent launch":
      return { action: "run", subject: name, note: flagValue(argv, "--prompt") ?? "" };
    case "agent list":
      return { action: "lookup", subject: name, note: "에이전트 목록" };
    case "agent show":
      return { action: "lookup", note: "에이전트 상태" };
    case "agent read":
      return { action: "lookup", note: "에이전트 대화" };
    case "agent wait":
      return { action: "lookup", note: "에이전트의 답을 기다림" };
    case "agent installed":
      return { action: "lookup", note: "쓸 수 있는 에이전트" };
    case "agent models":
      return { action: "lookup", note: "쓸 수 있는 모델" };
    case "agent send":
      return { action: "input", note: flagValue(argv, "--text") ?? "" };
    case "terminal close":
      return { action: "close", subject: name || (flagValue(argv, "--terminal") ?? "") };
    case "worktree show":
      return { action: "lookup", subject: name };
    case "worktree list":
      return { action: "lookup", note: "워크트리 목록" };
    case "repo list":
      return { action: "lookup", note: "저장소 목록" };
    case "status":
    case "orchestration status":
      return { action: "lookup", note: "Orca 상태" };
    default:
      // "help agent send" asks about a command, whatever it names.
      return command.startsWith("help")
        ? { action: "lookup", note: "명령 설명" }
        : { action: "run", subject: command };
  }
}

/** What `worktree set` changes, in the words of the board. */
function boardChange(argv: readonly string[]): string {
  const status = flagValue(argv, "--workspace-status");
  const comment = flagValue(argv, "--comment");
  if (comment) return comment;
  if (status) return STATUSES[status] ?? status;
  return argv.includes("--unread") ? "안 읽음으로 표시" : "정보 변경";
}

/** The columns every board starts with. */
const STATUSES: Readonly<Record<string, string>> = {
  todo: "할 일로 옮김",
  "in-progress": "진행 중으로 옮김",
  "in-review": "검토 중으로 옮김",
  completed: "완료로 옮김",
};
