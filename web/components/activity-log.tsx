import { memo, useMemo, useState } from "react";
import type { Activity } from "../../src/interfaces/dashboard/contract.ts";
import { type Action, type LogLine, logOf } from "../lib/activity-log.ts";
import { clock } from "../lib/time.ts";
import { moving } from "../lib/view-transition.ts";
import type { ApprovalRequest } from "../state/requests.ts";
import { Command } from "./command.tsx";
import { Icon, type IconName } from "./icon.tsx";
import { Said } from "./said.tsx";

const ACTIONS: Readonly<Record<Action, readonly [word: string, icon: IconName]>> = {
  create: ["생성", "plus"],
  remove: ["삭제", "trash"],
  input: ["입력", "terminal"],
  interrupt: ["중단", "stop"],
  close: ["닫기", "x"],
  edit: ["변경", "pencil"],
  lookup: ["조회", "search"],
  run: ["실행", "play"],
  login: ["로그인", "enter"],
  connect: ["연결", "plug"],
  access: ["접근", "lock"],
  grant: ["허용", "check"],
  ungrant: ["종료", "lock"],
  server: ["서버", "alert"],
};

interface ActivityLogProps {
  readonly activity: readonly Activity[];
  readonly requests: readonly ApprovalRequest[];
  /** The request that came here from its card last. */
  readonly filed: string | null;
}

export const ActivityLog = memo(function ActivityLog(props: ActivityLogProps) {
  const { activity, requests, filed } = props;
  // Lines newer than this came in while the page was open.
  const [openedAt] = useState(() => activity[0]?.seq ?? 0);
  const days = useMemo(
    () => logOf(activity, new Set(requests.map(({ id }) => id)), Date.now()),
    [activity, requests],
  );
  return (
    <section className="log" aria-labelledby="log-title">
      <h2 id="log-title" className="title">
        기록
      </h2>
      {days.length === 0 && <p className="group empty">아직 기록이 없습니다</p>}
      {days.map(({ label, lines }) => (
        <section key={label} aria-label={label}>
          <h3 className="label">{label}</h3>
          <ol className="group">
            {lines.map((line) => (
              <li key={line.key} className={line.key > openedAt ? "fresh" : undefined}>
                <Line line={line} filed={line.pending !== null && line.pending === filed} />
              </li>
            ))}
          </ol>
        </section>
      ))}
    </section>
  );
});

/** A line opens to show the commands behind it. */
const Line = memo(function Line({ line, filed }: { line: LogLine; filed: boolean }) {
  const { at, action, subject, note, times, ending, pending, commands } = line;
  const [word, icon] = ACTIONS[action];
  const content = (
    <>
      <time dateTime={at}>{clock(at)}</time>
      <Icon name={icon} />
      <span className="action">{word}</span>
      <span className="what">
        {subject && (
          <b style={filed ? moving("name", pending) : undefined}>
            <Said>{subject}</Said>
          </b>
        )}
        {note && (
          <span className="note">
            <Said>{note}</Said>
          </span>
        )}
        {times > 1 && <span className="note times">{times}번</span>}
      </span>
      {ending && <span className={`ending ${ending.tone}`}>{ending.text}</span>}
    </>
  );
  if (commands.length === 0) return <div className="line">{content}</div>;
  return (
    <details>
      <summary className="line">
        {content}
        <Icon name="chevron" />
      </summary>
      <div className="commands">
        {commands.map((argv, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the commands of a line only grow.
          <Command key={i} argv={argv} />
        ))}
      </div>
    </details>
  );
});
