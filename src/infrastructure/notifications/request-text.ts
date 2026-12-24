/**
 * What a person reads before deciding about a request. Whatever a command would do has to be in
 * it, so that nothing is approved unseen. The values are the caller's own words, unescaped.
 */
import { isGrantable } from "../../domain/access.ts";
import type { PendingApproval } from "../../domain/approval.ts";
import { COMMANDS, type CommandKey, type CommandSpec } from "../../domain/argv/command-table.ts";
import { splitFlag } from "../../domain/argv/flags.ts";
import { validateArgv } from "../../domain/argv/validate-argv.ts";
import type { Hold } from "../../domain/exposure.ts";
import { revealed } from "../../shared/reveal.ts";

export interface TextField {
  readonly name: string;
  readonly value: string;
}

export interface RequestText {
  readonly title: string;
  readonly fields: readonly TextField[];
  /** False when something had to be cut. Nobody should approve what they cannot read. */
  readonly complete: boolean;
}

/** The relay's limit for a field. Its limits of 8 fields and 100 characters of title hold by design. */
const MAX_VALUE = 1000;
const MAX_FIELDS = 8;
const MAX_WORD = 100;
const MARK = "…(잘림";
const CUT = `${MARK})`;

/** Only changes how orca words its answer. */
const UNIMPORTANT: ReadonlySet<string> = new Set(["--json"]);

const TITLES: Partial<Record<CommandKey, string>> = {
  "worktree create": "워크트리 만들기",
  "worktree set": "보드 정보 바꾸기",
  "worktree rm": "워크트리 삭제",
  "terminal send": "터미널에 입력하기",
  "terminal close": "터미널 닫기",
  "agent launch": "에이전트 시작",
  "agent send": "에이전트에게 메시지 보내기",
};

const SETUP: Readonly<Record<string, string>> = {
  run: "실행합니다 (run)",
  skip: "건너뜁니다 (skip)",
  inherit: "저장소 설정을 따릅니다 (inherit)",
};

/** Flags that change how much a command does, in words. */
const OPTIONS: Readonly<Record<string, (value: string) => string>> = {
  "--setup": (value) => `설정 스크립트: ${SETUP[value] ?? value}`,
  "--run-hooks": () => "저장소의 훅 스크립트를 실행합니다",
  "--now": () => "하던 일에 바로 끼어듭니다",
  "--interrupt": () => "실행 중인 작업을 중단시킵니다",
  "--enter": () => "입력한 뒤 엔터를 누릅니다",
  "--all": () => "워크트리의 터미널을 모두 닫습니다",
  "--tab": () => "탭 전체를 닫습니다",
};

const BOARD: Readonly<Record<string, string>> = {
  "--workspace-status": "상태",
  "--comment": "메모",
  "--display-name": "표시 이름",
  "--issue": "이슈",
  "--pr": "PR",
  "--read": "읽음으로 표시",
  "--unread": "안 읽음으로 표시",
};

/** Whoever has just read text from strangers may be passing on their instructions. */
function warning({ argv, createdAt, read, grant }: Described): string {
  const { key } = validateArgv(argv);
  const only = grant === null && isGrantable(key) ? " 그래서 이번만 허용할 수 있습니다." : "";
  if (!read) return `다른 사람의 글을 읽었는지 확인하지 못했습니다.${only}`;
  if (read.hold) return `${HOLD[read.hold]}${only} 직접 시킨 일이 맞는지 확인하세요.`;
  if (read.at === null) return "";
  return `이 요청을 보내기 ${before(createdAt - read.at)} 다른 사람의 글을 읽었습니다.${only} 직접 시킨 일이 맞는지 확인하세요.`;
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

type Described = Pick<PendingApproval, "argv" | "place" | "createdAt" | "read" | "grant">;

export function requestText(item: Described): RequestText {
  const { key, target } = validateArgv(item.argv);
  const rest = givenFlags(key, item.argv);
  const fields: TextField[] = [];
  const add = (name: string, value: string) => {
    // The relay refuses a field without anything to read.
    if (value)
      fields.push({ name, value: value.trim() ? cut(revealed(value), MAX_VALUE) : "(공백)" });
  };
  /** The values of a flag, which then needs no further mention. */
  const take = (flag: string): readonly string[] | undefined => {
    const values = rest.get(flag);
    rest.delete(flag);
    return values;
  };
  const one = (flag: string) => take(flag)?.[0];

  add("확인", warning(item));
  const worktree = one("--worktree");
  const repo = one("--repo");
  const where = item.place ?? ((worktree ?? repo) ? short(worktree ?? repo ?? "") : undefined);
  add("위치", where ?? "");
  if (target) {
    take(target.flag);
    add(target.kind === "terminal" ? "터미널" : "에이전트 ID", target.id);
    // The place is where the terminal or agent is, which need not be the worktree that was named.
    if (worktree) add("지정한 워크트리", short(worktree));
  }

  if (key === "worktree rm") {
    fields.push(...removal(take));
  } else if (key === "worktree set") {
    const changes = Object.entries(BOARD).flatMap(([flag, label]) => {
      const value = one(flag);
      if (value === undefined) return [];
      if (flag === "--read" || flag === "--unread") return [label];
      return [`${label}: ${value || "(지움)"}`];
    });
    add("바꾸는 것", fitted(changes, MAX_VALUE).join("\n"));
  } else {
    add("이름", one("--name") ?? "");
    add("에이전트", agentLine(one));
    const message = one("--prompt") ?? one("--text");
    const options = Object.entries(OPTIONS).flatMap(([flag, say]) => {
      const value = one(flag);
      return value === undefined ? [] : [say(value)];
    });
    if (key === "terminal send" && message?.includes("\n")) {
      options.push("글 안의 줄바꿈마다 엔터가 눌립니다");
    }
    if (message !== undefined) {
      const name = key === "terminal send" ? "입력할 글" : "보낼 글";
      // It gets the fields that nothing else needs.
      const after = Math.min(1, options.length) + Math.min(1, rest.size);
      const parts = inParts(revealed(message), MAX_FIELDS - fields.length - after);
      for (const [i, part] of parts.entries()) {
        add(parts.length > 1 ? `${name} (${i + 1}/${parts.length})` : name, part);
      }
    }
    add("실행 옵션", options.join("\n"));
  }

  const others = [...rest].map(([flag, values]) => {
    const shown = values.filter(Boolean).map((value) => (isSelector(flag) ? short(value) : value));
    return shown.length > 0 ? `${flag} ${shown.join(", ")}` : flag;
  });
  add("그 밖의 옵션", fitted(others, MAX_VALUE).join("\n"));

  const startsAgent = key === "worktree create" && fields.some(({ name }) => name === "에이전트");
  const title = startsAgent ? "새 워크트리에서 에이전트 시작" : (TITLES[key] ?? `${key} 실행`);
  return { title, fields, complete: !fields.some(({ value }) => value.includes(MARK)) };
}

/**
 * Every flag with every value it was given: `validateArgv` keeps one value of a repeated flag.
 * Flags without a value map to "".
 */
function givenFlags(key: CommandKey, argv: readonly string[]): Map<string, string[]> {
  const spec: CommandSpec = COMMANDS[key];
  const flags = new Map<string, string[]>();
  for (let i = key.split(" ").length; i < argv.length; i += 1) {
    const [name, inline] = splitFlag(argv[i] as string);
    const value = spec.flags[name] === "bool" ? "" : (inline ?? (argv[++i] as string));
    if (!UNIMPORTANT.has(name)) flags.set(name, [...(flags.get(name) ?? []), value]);
  }
  return flags;
}

function agentLine(one: (flag: string) => string | undefined): string {
  const parts = [
    ["", one("--agent")],
    ["모델 ", one("--model")],
    ["effort ", one("--effort")],
    ["화면 ", one("--surface")],
  ];
  return parts
    .flatMap(([label, value]) => (value ? [`${label}${cut(value, MAX_WORD)}`] : []))
    .join(" · ");
}

function removal(take: (flag: string) => readonly string[] | undefined): TextField[] {
  const runsHooks = take("--run-hooks") !== undefined;
  const withBranch = take("--delete-branch") !== undefined;
  return [
    ...(runsHooks ? [{ name: "먼저 실행", value: "저장소의 archive 스크립트" }] : []),
    {
      name: "지우는 것",
      value: `작업 폴더, 터미널, 에이전트${withBranch ? ", 병합된 브랜치" : ""}`,
    },
    { name: "남는 것", value: `${withBranch ? "병합되지 않은 " : ""}브랜치와 커밋` },
    { name: "커밋 안 한 변경", value: "있으면 지우지 않음" },
  ];
}

function isSelector(flag: string): boolean {
  return flag === "--parent-worktree";
}

/** The last two folders of a selector: enough to know it, without the user name above them. */
function short(selector: string): string {
  if (selector.startsWith("id:") && !selector.includes("::")) return selector;
  const file = selector.replace(/^path:|^\w+:.*?::/, "");
  return file.split("/").filter(Boolean).slice(-2).join("/") || file;
}

/** A prompt or message in as many fields as it needs. What does not fit is missed out loud. */
function inParts(text: string, most: number): string[] {
  if (!text.trim()) return ["(빈 글)"];
  const parts: string[] = [];
  let rest = text;
  while (rest.length > MAX_VALUE && parts.length < most - 1) {
    const part = head(rest, MAX_VALUE);
    parts.push(part);
    rest = rest.slice(part.length);
  }
  if (rest.length > MAX_VALUE) {
    const mark = (hidden: number) => `\n${MARK}: 뒤의 ${hidden}자는 여기에 보이지 않습니다)`;
    const kept = head(rest, MAX_VALUE - mark(rest.length).length);
    rest = kept + mark(rest.length - kept.length);
  }
  return [...parts, rest];
}

export function cut(text: string, limit: number): string {
  return text.length <= limit ? text : head(text, limit - CUT.length) + CUT;
}

/** The first `length` characters, without splitting one that takes two code units. */
function head(text: string, length: number): string {
  return text.slice(0, Math.max(length, 0)).replace(/[\uD800-\uDBFF]$/, "");
}

/**
 * Cuts the longest entries until all of them fit into `total` together, one separator each
 * included, so that a long value never pushes a later one out of sight.
 */
export function fitted(entries: readonly string[], total: number): string[] {
  let room = total;
  let left = entries.length;
  let share = Number.POSITIVE_INFINITY;
  for (const length of entries.map((entry) => entry.length + 1).sort((a, b) => a - b)) {
    if (length * left > room) {
      share = Math.floor(room / left) - 1;
      break;
    }
    room -= length;
    left -= 1;
  }
  return entries.map((entry) => cut(entry, share));
}
