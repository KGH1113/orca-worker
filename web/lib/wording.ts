import { commandOf, flagValue, worktreeName } from "./argv.ts";

/** Everything the page says about a request, from the question to its outcome. */
export interface Wording {
  /** What approving does, in two words. */
  readonly action: string;
  readonly removes: boolean;
  /** What it does it to. */
  readonly name: string;
  readonly running: string;
  readonly done: string;
  readonly failed: string;
  readonly uncertain: string;
  readonly kept: string;
  readonly expired: string;
  /** The consequences, as label and value. */
  readonly effects: readonly (readonly [label: string, value: string])[];
}

/** One entry per command that needs an approval; anything else is described by its command. */
export function wordingFor(argv: readonly string[]): Wording {
  const command = commandOf(argv);
  const name = worktreeName(argv);
  return command === "worktree rm" && name ? removal(name, argv) : generic(command);
}

function removal(name: string, argv: readonly string[]): Wording {
  const withBranch = argv.includes("--delete-branch");
  const withHooks = argv.includes("--run-hooks");
  return {
    action: "워크트리 삭제",
    removes: true,
    name,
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
  };
}

function generic(command: string): Wording {
  return {
    action: "명령 실행",
    removes: false,
    name: command,
    running: "실행하는 중",
    done: "실행했습니다",
    failed: "실행했지만 실패했습니다",
    uncertain: "실행됐는지 확인하지 못했습니다",
    kept: "실행하지 않았습니다",
    expired: "시간이 지나 실행하지 않았습니다",
    effects: [],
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
