/** What the notices say. Names come from callers, so they are quoted and can never ping anyone. */
import type { ApprovalEnding } from "../../application/ports/approval-notifier.ts";
import type { NotifySettings } from "../../application/server/settings.ts";
import type { Approver, PendingApproval } from "../../domain/approval.ts";
import { validateArgv } from "../../domain/argv/validate-argv.ts";
import { clip } from "../../shared/text.ts";
import { cut, fitted, requestText } from "./request-text.ts";

interface Field {
  readonly name: string;
  readonly value: string;
  readonly inline?: boolean;
}

/** The parts of a Discord webhook message that are used here. */
export interface WebhookMessage {
  readonly content: string;
  readonly allowed_mentions: { readonly parse: readonly []; readonly users?: readonly string[] };
  readonly embeds: readonly {
    readonly color: number;
    readonly description: string;
    readonly fields: readonly Field[];
    readonly footer?: { readonly text: string };
  }[];
}

const MAX_EMBED_VALUES = 5000;

const COLOR = { waiting: 0xe5a50a, good: 0x2e9e6b, bad: 0xd1453b, quiet: 0x8a8f98 } as const;

const ENDINGS: Readonly<
  Record<ApprovalEnding["kind"], readonly [text: string, color: keyof typeof COLOR]>
> = {
  done: ["승인해서 실행했습니다", "good"],
  failed: ["승인했지만 실행에 실패했습니다", "bad"],
  unclear: ["승인했지만 결과를 확인하지 못했습니다. Orca에서 직접 확인하세요.", "bad"],
  refused: ["승인했지만 허용되지 않아 실행하지 않았습니다", "bad"],
  denied: ["거부해서 실행하지 않았습니다", "quiet"],
  expired: ["시간이 지나 실행하지 않았습니다", "quiet"],
  dropped: ["서버가 멈춰 요청이 취소됐습니다", "quiet"],
};

const APPROVERS: Readonly<Record<Approver, string>> = {
  dashboard: "대시보드",
  cli: "명령줄",
  discord: "Discord",
};

export function waitingMessage(
  item: PendingApproval,
  { dashboardUrl }: NotifySettings,
  mentionUserId: string | null,
): WebhookMessage {
  const where = dashboardUrl
    ? `[대시보드에서 승인하거나 거부하기](${dashboardUrl})`
    : `대시보드나 서버의 \`orca-worker approve ${item.id}\`로 승인합니다`;
  return message(item, mentionUserId, "waiting", where, [
    requester(item),
    { name: "만료", value: time(item.expiresAt, "R"), inline: true },
    ...whatFields(item),
  ]);
}

export function endedMessage(
  item: PendingApproval,
  ending: ApprovalEnding,
  now: number,
): WebhookMessage {
  const [text, color] = ENDINGS[ending.kind];
  const decided = "approver" in ending ? `${APPROVERS[ending.approver]}, ` : "";
  return message(item, null, color, text, [
    requester(item),
    { name: "끝난 때", value: `${decided}${time(now, "t")}`, inline: true },
  ]);
}

export function testMessage(
  state: "sent" | "edited",
  mentionUserId: string | null,
): WebhookMessage {
  const [text, color] =
    state === "sent"
      ? (["이 메시지를 고칠 수 있는지 확인하는 중입니다", "waiting"] as const)
      : (["보내기와 고치기 모두 됩니다", "good"] as const);
  return {
    content: `${ping(mentionUserId)}orca-worker 알림 시험`,
    allowed_mentions: allow(mentionUserId),
    embeds: [{ color: COLOR[color], description: text, fields: [] }],
  };
}

function message(
  item: PendingApproval,
  mentionUserId: string | null,
  color: keyof typeof COLOR,
  description: string,
  fields: readonly Field[],
): WebhookMessage {
  return {
    content: `${ping(mentionUserId)}${subjectOf(item)}`,
    allowed_mentions: allow(mentionUserId),
    embeds: [{ color: COLOR[color], description, fields, footer: { text: item.id } }],
  };
}

/** The worktree with the folder it is in, which Orca names after the repo. Not the whole path. */
function subjectOf(item: PendingApproval): string {
  const { key, flags } = validateArgv(item.argv);
  const worktree = flags.get("--worktree");
  if (key !== "worktree rm" || typeof worktree !== "string") {
    return `승인 요청: ${requestText(item).title}`;
  }
  const folders = worktree.replace(/^path:|^\w+:.*?::/, "").split("/");
  return `워크트리 삭제 승인 요청: ${quoted(folders.filter(Boolean).slice(-2).join("/"))}`;
}

/** The same facts the relay's message shows. A removal's subject already says where. */
function whatFields(item: PendingApproval): Field[] {
  const removes = validateArgv(item.argv).key === "worktree rm";
  const { fields } = requestText(item);
  const shown = removes ? fields.filter(({ name }) => name !== "위치") : fields;
  // Discord takes 6000 characters per embed, description and fences included.
  const values = fitted(
    shown.map(({ value }) => value),
    MAX_EMBED_VALUES,
  );
  return shown.map(({ name, value }, index) => ({
    name,
    value: removes ? value : fenced(values[index] ?? value),
  }));
}

/** The caller's words as code, so that no link or markup in them takes effect. */
function fenced(value: string): string {
  const plain = cut(value.replaceAll("`", "'"), 1000);
  return plain.includes("\n") ? `\`\`\`\n${plain}\n\`\`\`` : `\`${plain}\``;
}

function requester({ requestedBy }: PendingApproval): Field {
  return { name: "요청한 쪽", value: quoted(requestedBy), inline: true };
}

/** Discord shows times in the reader's own time zone; "R" counts down. */
function time(ms: number, style: "R" | "t"): string {
  return `<t:${Math.floor(ms / 1000)}:${style}>`;
}

function quoted(text: string): string {
  return `\`${clip(text.replaceAll("`", "'"), 100)}\``;
}

function ping(userId: string | null): string {
  return userId ? `<@${userId}> ` : "";
}

function allow(userId: string | null): WebhookMessage["allowed_mentions"] {
  return userId ? { parse: [], users: [userId] } : { parse: [] };
}
