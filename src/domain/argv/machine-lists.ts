/**
 * Lists that orca prints for the whole machine. The agent cuts them down to the allowed repos:
 * rows of other repos, counts that include them and fields that mention them never leave.
 */
import { isRecord } from "../../shared/json.ts";
import { RejectedError } from "../errors.ts";
import type { RunReport } from "../job.ts";
import { readAnswer, replaceOutput, withhold } from "../orca-answer.ts";
import type { CommandKey } from "./command-table.ts";
import type { RepoPolicy } from "./repo-policy.ts";
import { checkWorktreeSelector } from "./selectors.ts";
import type { ValidCommand } from "./validate-argv.ts";

type Row = Readonly<Record<string, unknown>>;

interface ListSpec {
  /** Where `result` keeps the rows. */
  readonly rows: string;
  /** With this flag orca itself stays inside one allowed repo or worktree. */
  readonly narrowedBy?: string;
  /** The field that says which repo a row belongs to. */
  readonly owner: string;
  readonly isAllowed: (owner: string, row: Row, policy: RepoPolicy) => boolean;
  /** What is passed on of a row: enough to pick the next command, small enough to poll. */
  readonly fields: readonly string[];
}

const LISTS: Partial<Record<CommandKey, ListSpec>> = {
  "repo list": {
    rows: "repos",
    owner: "id",
    isAllowed: isAllowedRepo,
    fields: ["id", "displayName", "path", "kind"],
  },
  "worktree list": {
    rows: "worktrees",
    narrowedBy: "--repo",
    owner: "id",
    isAllowed: isInAllowedRepo,
    fields: [
      "id",
      "repoId",
      "path",
      "displayName",
      "branch",
      "baseRef",
      "isMainWorktree",
      "isArchived",
      "isUnread",
      "workspaceStatus",
      "comment",
      "linkedIssue",
      "linkedPR",
      "createdWithAgent",
      "createdAt",
      "lastActivityAt",
    ],
  },
  "agent list": {
    rows: "agents",
    narrowedBy: "--worktree",
    owner: "worktreeId",
    isAllowed: isInAllowedRepo,
    fields: [
      "orcaSessionId",
      "kind",
      "agent",
      "state",
      "worktreeId",
      "workspace",
      "repo",
      "title",
      "lastAssistantMessage",
      "updatedAt",
    ],
  },
  "terminal list": {
    rows: "terminals",
    narrowedBy: "--worktree",
    owner: "worktreeId",
    isAllowed: isInAllowedRepo,
    fields: [
      "handle",
      "worktreeId",
      "branch",
      "title",
      "connected",
      "writable",
      "lastOutputAt",
      "preview",
    ],
  },
};

/** A list command that would show every repo on the machine. */
export class MachineList {
  private constructor(
    private readonly spec: ListSpec,
    private readonly limit: number,
  ) {}

  /** Undefined when the command is not a list or already names an allowed repo or worktree. */
  static of({ key, flags }: ValidCommand): MachineList | undefined {
    const spec = LISTS[key];
    if (!spec || (spec.narrowedBy && flags.has(spec.narrowedBy))) return undefined;
    return new MachineList(spec, Number(flags.get("--limit") ?? Number.POSITIVE_INFINITY));
  }

  /** What to run: the limit counts rows the caller may see, so orca has to print all of them. */
  argvFor(argv: readonly string[]): readonly string[] {
    const at = argv.findIndex((token) => /^--limit(?:=|$)/.test(token));
    return at < 0 ? argv : argv.toSpliced(at, argv[at] === "--limit" ? 2 : 1);
  }

  /** The report with only allowed rows, or without any output when it cannot be understood. */
  scope(report: RunReport, policy: RepoPolicy): RunReport {
    const answer = readAnswer(report.stdout);
    if (!answer) return withhold(report);
    if (!answer.ok) return replaceOutput(report, answer);
    const { result } = answer;
    const { rows: name, owner, isAllowed, fields } = this.spec;
    const rows = result[name];
    // Rows without an owner exist, but when no row has one the field was renamed.
    if (
      !Array.isArray(rows) ||
      !rows.every(isRecord) ||
      (rows.length > 0 && !rows.some((row) => typeof row[owner] === "string"))
    ) {
      return withhold(report);
    }
    const allowed = rows.filter((row) => {
      const value = row[owner];
      return typeof value === "string" && isAllowed(value, row, policy);
    });
    const shown = allowed.slice(0, this.limit).map((row) => pick(row, fields));
    const scoped: Record<string, unknown> = { [name]: shown };
    if ("totalCount" in result) scoped.totalCount = allowed.length;
    if ("truncated" in result) {
      scoped.truncated = result.truncated !== false || shown.length < allowed.length;
    }
    return replaceOutput(report, { ok: true, result: scoped });
  }
}

function pick(row: Row, fields: readonly string[]): Row {
  return Object.fromEntries(
    fields.flatMap((field) => (row[field] == null ? [] : [[field, row[field]]])),
  );
}

function isAllowedRepo(id: string, row: Row, policy: RepoPolicy): boolean {
  const repo = policy.repos.get(id);
  if (!repo || typeof row.path !== "string" || !row.path.startsWith("/")) return false;
  try {
    return policy.resolvePath(row.path) === repo.path;
  } catch {
    return false;
  }
}

/** The rule for `--worktree id:<worktree>`, so a list never shows what a command would refuse. */
function isInAllowedRepo(worktree: string, _row: Row, policy: RepoPolicy): boolean {
  try {
    checkWorktreeSelector("--worktree", `id:${worktree}`, policy);
    return true;
  } catch (error) {
    if (error instanceof RejectedError) return false;
    throw error;
  }
}
