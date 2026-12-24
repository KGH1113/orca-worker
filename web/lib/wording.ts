import type { GrantLength, Hold, PendingView } from "../../src/interfaces/dashboard/contract.ts";
import { commandOf, type Flag, flagsOf, flagValue, folderName, worktreeName } from "./argv.ts";

/** Everything the page says about a request, from the question to its outcome. */
export interface Wording {
  /** What approving does, in two words. */
  readonly action: string;
  readonly icon: "plus" | "pencil" | "play" | "terminal" | "stop" | "x" | "trash";
  readonly removes: boolean;
  /** What it does it to. */
  readonly name: string;
  /** What will happen, in one line. A removal says it in its effects instead. */
  readonly summary?: string;
  /** The buttons and the row that says when it was pressed. */
  readonly approve: string;
  readonly approved: string;
  readonly running: string;
  readonly done: string;
  readonly failed: string;
  readonly uncertain: string;
  readonly kept: string;
  readonly expired: string;
  /** The consequences, as label and value. */
  readonly effects: readonly Said[];
  /** What somebody wrote, and any value too long for a row. Shown in full. */
  readonly texts: readonly Said[];
}

type Said = readonly [label: string, value: string];

/** Acting commands have words of their own; anything else is described by its command. */
export function wordingFor(argv: readonly string[], place: string | null = null): Wording {
  const command = commandOf(argv);
  const name = worktreeName(argv);
  if (command === "worktree rm" && name) return removal(name, argv);
  return request(command, flagsOf(argv), place);
}

function removal(name: string, argv: readonly string[]): Wording {
  const withBranch = argv.includes("--delete-branch");
  const withHooks = argv.includes("--run-hooks");
  return {
    action: "워크트리 삭제",
    icon: "trash",
    removes: true,
    name,
    approve: "승인",
    approved: "승인",
    running: "지우는 중",
    done: "지웠습니다",
    failed: "지우지 못했습니다",
    uncertain: "지웠는지 확인하지 못했습니다",
    kept: "지우지 않았습니다",
    expired: "시간이 지나 지우지 않았습니다",
    effects: [
      ...(withHooks ? [["먼저 실행", "저장소의 archive 스크립트"] as const] : []),
      ["지우는 것", `작업 폴더, 터미널, 에이전트${withBranch ? ", 병합된 브랜치" : ""}`],
      ["남는 것", `${withBranch ? "병합되지 않은 " : ""}브랜치와 커밋`],
      ["커밋 안 한 변경", "있으면 지우지 않음"],
    ],
    texts: [],
  };
}

type Outcomes = Pick<Wording, "running" | "done" | "failed" | "uncertain" | "kept" | "expired">;

/** `stem` is "만들" for 만들다; the past forms are spelled out. */
function outcomes(running: string, past: string, stem: string): Outcomes {
  return {
    running: `${running} 중`,
    done: `${past}습니다`,
    failed: `${stem}지 못했습니다`,
    uncertain: `${past}는지 확인하지 못했습니다`,
    kept: `${stem}지 않았습니다`,
    expired: `시간이 지나 ${stem}지 않았습니다`,
  };
}

const RUN: Outcomes = {
  running: "실행하는 중",
  done: "실행했습니다",
  failed: "실행했지만 실패했습니다",
  uncertain: "실행됐는지 확인하지 못했습니다",
  kept: "실행하지 않았습니다",
  expired: "시간이 지나 실행하지 않았습니다",
};
const CREATE = outcomes("만드는", "만들었", "만들");
const CHANGE = outcomes("바꾸는", "바꿨", "바꾸");
const START = outcomes("시작하는", "시작했", "시작하");
const SEND = outcomes("보내는", "보냈", "보내");
const CLOSE = outcomes("닫는", "닫았", "닫");

interface Kind extends Outcomes {
  readonly action: string;
  readonly icon: Wording["icon"];
  readonly summary: (given: ReadonlyMap<string, string | true>) => string;
  /** The flag that names what the request is about, and so is the heading. */
  readonly subject?: "--name" | "--worktree" | "--terminal" | "--id";
}

const KINDS: Readonly<Record<string, Kind>> = {
  "worktree create": {
    ...CREATE,
    action: "워크트리 생성",
    icon: "plus",
    subject: "--name",
    summary: (given) =>
      given.has("--agent")
        ? "새 워크트리를 만들고 에이전트를 시작합니다"
        : "새 워크트리를 만듭니다",
  },
  "worktree set": {
    ...CHANGE,
    action: "워크트리 변경",
    icon: "pencil",
    subject: "--worktree",
    summary: () => "보드에 보이는 정보를 바꿉니다",
  },
  "agent launch": {
    ...START,
    action: "에이전트 시작",
    icon: "play",
    subject: "--worktree",
    summary: () => "이 워크트리에서 에이전트를 시작합니다",
  },
  "agent send": {
    ...SEND,
    action: "메시지 보내기",
    icon: "terminal",
    subject: "--id",
    summary: (given) =>
      given.has("--now")
        ? "하던 일에 끼어들어 에이전트에게 메시지를 보냅니다"
        : "에이전트에게 메시지를 보냅니다",
  },
  "terminal send": {
    ...SEND,
    action: "터미널 입력",
    icon: "terminal",
    subject: "--terminal",
    summary: typing,
  },
  "terminal close": {
    ...CLOSE,
    action: "터미널 닫기",
    icon: "x",
    subject: "--terminal",
    summary: (given) => {
      if (given.has("--all")) return "워크트리의 터미널을 모두 닫습니다";
      return given.has("--tab") ? "터미널 탭을 닫습니다" : "터미널을 닫습니다";
    },
  },
};

function typing(given: ReadonlyMap<string, string | true>): string {
  const written = given.get("--text");
  const text = written !== undefined;
  // In a terminal a line break is Enter, whether or not --enter is given.
  const enter = given.has("--enter") || (typeof written === "string" && written.includes("\n"));
  if (given.has("--interrupt")) {
    if (text) return "하던 일을 중단시키고 터미널에 입력합니다";
    return "터미널에서 하던 일을 중단시킵니다";
  }
  if (text) return enter ? "터미널에 입력하고 Enter를 누릅니다" : "터미널에 입력만 합니다";
  return enter ? "터미널에서 Enter를 누릅니다" : "터미널에 신호를 보냅니다";
}

/** How a flag reads. One that is missing here is shown by its own name, so nothing goes unseen. */
const LABELS: Readonly<Record<string, string>> = {
  "--repo": "저장소",
  "--name": "이름",
  "--worktree": "워크트리",
  "--terminal": "터미널",
  "--id": "에이전트 세션",
  "--agent": "에이전트",
  "--model": "모델",
  "--effort": "생각 수준",
  "--surface": "여는 곳",
  "--setup": "setup 스크립트",
  "--base-branch": "기준 브랜치",
  "--branch": "브랜치",
  "--reference": "참고 자료",
  "--reference-site": "참고 사이트",
  "--issue": "GitHub 이슈",
  "--pr": "GitHub PR",
  "--linear-issue": "Linear 이슈",
  "--gitlab-issue": "GitLab 이슈",
  "--gitlab-mr": "GitLab MR",
  "--comment": "메모",
  "--display-name": "표시 이름",
  "--workspace-status": "상태",
  "--parent-worktree": "상위 워크트리",
  "--prompt": "프롬프트",
  "--text": "보낼 내용",
  "--wait-submit": "제출 확인 대기",
};

/** What a flag without a value does. */
const SWITCHES: Readonly<Record<string, Said>> = {
  "--no-parent": ["상위 워크트리", "두지 않음"],
  "--run-hooks": ["훅", "저장소의 스크립트를 실행"],
  "--activate": ["Orca 화면", "이 워크트리로 바꿈"],
  "--read": ["읽음 표시", "읽음으로"],
  "--unread": ["읽음 표시", "안 읽음으로"],
  "--enter": ["Enter", "누름"],
  "--interrupt": ["중단", "하던 일을 멈춤"],
  "--tab": ["닫는 범위", "탭 전체"],
  "--all": ["닫는 범위", "워크트리의 모든 터미널"],
  "--now": ["전달", "하던 일에 끼어들어 바로"],
};

/** Allowed values in words. Any other value is shown as it is. */
const VALUES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "--surface": { chat: "채팅", terminal: "터미널" },
  "--setup": { run: "실행함", skip: "실행하지 않음", inherit: "저장소 설정을 따름" },
  "--workspace-status": {
    todo: "할 일",
    "in-progress": "진행 중",
    "in-review": "검토 중",
    completed: "완료",
  },
  "--issue": { null: "연결을 끊음" },
  "--pr": { null: "연결을 끊음" },
  "--comment": { "": "지움" },
  "--display-name": { "": "지움" },
};

/** Somebody's own words. */
const WRITTEN: ReadonlySet<string> = new Set([
  "--prompt",
  "--text",
  "--comment",
  "--reference",
  "--reference-site",
]);
const ROW_CHARS = 60;

function request(command: string, flags: readonly Flag[], place: string | null): Wording {
  const kind = Object.hasOwn(KINDS, command) ? KINDS[command] : undefined;
  const given = new Map(flags);
  const subject = kind?.subject;
  const value = subject ? given.get(subject) : undefined;
  // A terminal or agent is an id to a person, so the place it is in comes first.
  const elsewhere = subject === "--terminal" || subject === "--id";
  const named = typeof value === "string" ? value : undefined;
  const folder = given.get("--worktree");
  const name =
    (elsewhere
      ? (place ?? named)
      : subject === "--worktree"
        ? named && folderName(named)
        : named) ??
    place ??
    (typeof folder === "string" ? folderName(folder) : undefined) ??
    command;

  const effects: Said[] = [];
  const texts: Said[] = [];
  const where = elsewhere || name === place ? null : place;
  if (where) effects.push(["위치", where]);
  for (const [flag, raw] of flags) {
    // Only how the answer is printed.
    if (flag === "--json") continue;
    // The heading says these already. Full paths and ids stay in the command below.
    if (flag === subject && raw === name) continue;
    if (flag === "--worktree" && subject === "--worktree") continue;
    if (flag === "--repo" && where) continue;
    if (raw === true) {
      effects.push(SWITCHES[flag] ?? [flag, "켜짐"]);
      continue;
    }
    const words = VALUES[flag];
    const said = words && Object.hasOwn(words, raw) ? (words[raw] as string) : raw;
    const label = LABELS[flag] ?? flag;
    const long = said.length > ROW_CHARS || said.includes("\n");
    if (long || (WRITTEN.has(flag) && said === raw)) texts.push([label, said]);
    else effects.push([label, said]);
  }
  const { running, done, failed, uncertain, kept, expired } = kind ?? RUN;
  return {
    running,
    done,
    failed,
    uncertain,
    kept,
    expired,
    action: kind?.action ?? "명령 실행",
    icon: kind?.icon ?? "play",
    summary: kind?.summary(given) ?? command,
    removes: false,
    name,
    approve: "이번만 허용",
    approved: "허용",
    effects,
    texts,
  };
}

/** Short enough for a line in the log. */
const REASONS: Readonly<Record<string, string>> = {
  unauthorized: "맞지 않는 토큰",
  forbidden: "허용하지 않는 접근",
  "not found": "없는 주소",
  "method not allowed": "지원하지 않는 방식",
  "bad request": "잘못된 형식",
  "bearer credentials are not accepted on approval routes": "토큰으로 승인 화면에 접근",
  "agent address not in allow_from": "허용하지 않은 주소에서 온 에이전트",
  "wrong passphrase": "패스프레이즈가 틀림",
  "too many attempts": "너무 많이 틀려 잠시 막음",
  "orca unavailable": "컴퓨터나 Orca가 응답하지 않음",
  "agent busy": "컴퓨터가 다른 명령을 실행하는 중",
  "result lost": "실행 중에 연결이 끊김",
  timeout: "제한 시간을 넘김",
  "unexpected output": "Orca의 답을 알아볼 수 없음",
  "too many pending approvals": "기다리는 요청이 너무 많음",
  "not found or expired": "이미 처리됐거나 만료된 요청",
  "internal error": "서버 내부 오류",
};

/** Refusals that name what they are about. The first match counts. */
const PATTERNS: readonly (readonly [RegExp, (match: RegExpMatchArray) => string])[] = [
  [/^(--?[\w-]+)$/, ([, flag]) => `쓸 수 없는 플래그 ${flag}`],
  [/^flag not allowed for .*?: (--?[\w-]+)(?: \(|$)/, ([, flag]) => `쓸 수 없는 플래그 ${flag}`],
  [/ requires (--.+)$/, ([, flags]) => `빠진 플래그 ${flags}`],
  [/path outside repo allowlist$/, () => "허용한 저장소 밖의 경로"],
  [/path cannot be resolved$/, () => "없는 경로"],
  [/repo id not in allowlist$/, () => "허용하지 않은 저장소"],
  [/no such terminal$/, () => "없는 터미널"],
  [/no such agent$/, () => "없는 에이전트"],
  [/: at most \d+ with a time limit/, () => "제한 시간보다 긴 대기"],
  [/^help: no command (.+)$/, ([, name]) => `없는 명령 ${name}`],
  [/^verb: (.+)$/, ([, verb]) => `허용하지 않는 명령 ${verb}`],
  [/^(\w+): allowed subcommands are /, ([, verb]) => `허용하지 않는 명령 ${verb}`],
  [/^(?:duplicate flag: )?(--[\w-]+)/, ([, flag]) => `잘못 쓴 플래그 ${flag}`],
];

/** The server lost track of the run: orca may or may not have done it. */
export function isUnclear(reason: string | null): boolean {
  return reason === "result lost" || reason === "timeout";
}

/** A server reason in plain words, or as it is when there is no translation. */
export function explain(reason: string): string {
  const known = REASONS[reason];
  if (known) return known;
  for (const [pattern, say] of PATTERNS) {
    const match = reason.match(pattern);
    if (match) return say(match);
  }
  return reason;
}

/** Why a run failed, as far as the log knows. */
export function failureText(exit: number | null, reason: string | null): string {
  return reason && reason !== "ran" ? explain(reason) : `종료 코드 ${exit}`;
}

/** The prompt a worktree was created with, if the log still has it. */
export function promptFor(
  name: string,
  log: readonly { readonly argv: readonly string[] | null }[],
): string | undefined {
  const creation = log.find(
    ({ argv }) =>
      argv && commandOf(argv) === "worktree create" && flagValue(argv, "--name") === name,
  );
  return creation?.argv ? flagValue(creation.argv, "--prompt") : undefined;
}

/** 이 or 가 after a name. Names in other scripts usually end in a vowel sound. */
export function subjectParticle(name: string): "이" | "가" {
  const code = (name.codePointAt(name.length - 1) ?? 0) - 0xac00;
  return code >= 0 && code <= 0xd7a3 - 0xac00 && code % 28 !== 0 ? "이" : "가";
}

/**
 * What the second button allows: the token goes on without asking, for a while. A day is only
 * offered where somebody notices what the token's holder reads.
 */
export const GRANTS: Readonly<
  Record<GrantLength, { readonly button: string; readonly means: string }>
> = {
  hour: { button: "1시간 허용", means: "한 시간 동안 묻지 않고 실행합니다." },
  day: {
    button: "계속 허용",
    means: "길어도 하루 동안 묻지 않고 실행합니다. 다른 사람의 글을 읽으면 끝납니다.",
  },
};

/** Whoever has just read text from strangers may be passing on their instructions. */
export function readWarning({ createdAt, read, grant, argv }: PendingView): string | null {
  const only =
    grant === null && !ALWAYS_ASKED.has(commandOf(argv))
      ? " 그래서 이번만 허용할 수 있습니다."
      : "";
  if (!read) return `다른 사람의 글을 읽었는지 확인하지 못했습니다.${only}`;
  if (read.hold) return `${HOLD[read.hold]}${only} 직접 시킨 일이 맞는지 확인하세요.`;
  if (read.at === null) return null;
  const ms = Date.parse(createdAt) - Date.parse(read.at);
  return `이 요청을 보내기 ${before(ms)} 다른 사람의 글을 읽었습니다.${only} 직접 시킨 일이 맞는지 확인하세요.`;
}

function before(ms: number): string {
  const minutes = ms / 60_000;
  if (minutes < 1) return "바로 전에";
  if (minutes < 59.5) return `${Math.round(minutes)}분 전에`;
  const hours = minutes / 60;
  return hours < 47.5 ? `${Math.round(hours)}시간 전에` : `${Math.round(hours / 24)}일 전에`;
}

const HOLD: Readonly<Record<Hold, string>> = {
  reading: "이 요청을 보낸 쪽이 지금 다른 사람의 글을 처리하고 있습니다.",
  stopped: "이 요청을 보낸 쪽은 지금 멈춰 둔 상태입니다.",
};

/** Never covered by a longer permission, whatever was read. */
const ALWAYS_ASKED: ReadonlySet<string> = new Set(["worktree rm", "terminal send"]);
