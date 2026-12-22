import { memo, useEffect, useMemo, useRef } from "react";
import { clock } from "../lib/time.ts";
import { moving } from "../lib/view-transition.ts";
import { explain, type Wording, wordingFor } from "../lib/wording.ts";
import { useExpired } from "../state/countdown.ts";
import {
  type ApprovalRequest,
  type Decision,
  isSettledWell,
  isWaiting,
  type Outcome,
} from "../state/requests.ts";
import { Command } from "./command.tsx";
import { Icon, type IconName } from "./icon.tsx";
import { Row } from "./rows.tsx";
import { Said, saidClass } from "./said.tsx";
import { TimeLeft } from "./time-left.tsx";

/** Long enough to read the result; after that it is in the log. */
const DISMISS_AFTER_MS = 5000;

/** What keeps the person from approving right now. */
export type Obstacle = "agent" | "server" | null;

interface RequestCardProps {
  readonly request: ApprovalRequest;
  readonly obstacle: Obstacle;
  /** The prompt the worktree was created with, as a reminder of what it was for. */
  readonly prompt: string | undefined;
  /** Another request waits, so nothing on the page may move on its own. */
  readonly othersWait: boolean;
  readonly onDecide: (request: ApprovalRequest, kind: Decision) => void;
  readonly onDismiss: (request: ApprovalRequest) => void;
}

export const RequestCard = memo(function RequestCard(props: RequestCardProps) {
  const { request, obstacle, prompt, othersWait, onDecide, onDismiss } = props;
  const { argv, outcome } = request;
  const wording = useMemo(() => wordingFor(argv), [argv]);
  const expired = useExpired(request.deadline);
  const waiting = isWaiting(request);
  const hint = hintFor(request, obstacle);
  const card = useRef<HTMLElement>(null);

  const decide = (kind: Decision) => {
    // The buttons go away, so the keyboard stays with the card.
    card.current?.focus({ preventScroll: true });
    onDecide(request, kind);
  };

  useEffect(() => {
    if (othersWait || !isSettledWell(request)) return;
    const timer = setTimeout(() => onDismiss(request), DISMISS_AFTER_MS);
    return () => clearTimeout(timer);
  }, [request, othersWait, onDismiss]);

  return (
    <article
      ref={card}
      tabIndex={-1}
      className={waiting ? "card waiting" : "card"}
      aria-label={`${wording.action} ${wording.name}`}
      style={moving("card", request.id)}
    >
      <header>
        <p className="action">
          <Icon name={wording.removes ? "trash" : "play"} />
          {wording.action}
        </p>
        <p>
          <Said>{request.requestedBy}</Said>, {clock(request.createdAt)}
        </p>
      </header>
      <h3 className={saidClass(wording.name)}>
        <span style={moving("name", request.id)}>{wording.name}</span>
      </h3>
      {prompt && (
        <p className="prompt">
          <Said>{prompt}</Said>
        </p>
      )}
      <dl>
        {wording.effects.map(([label, value]) => (
          <Row key={label} label={label}>
            {value}
          </Row>
        ))}
        <TimeRow request={request} />
        {outcome?.kind === "refused" && <Row label="이유">{explain(outcome.reason)}</Row>}
      </dl>
      <Command argv={argv} />
      {outcome?.kind === "failed" && (
        <pre className={saidClass(outcome.output)}>{outcome.output}</pre>
      )}
      {hint && <p className="hint">{hint}</p>}
      <footer aria-live="polite">
        {waiting ? (
          <>
            <button type="button" disabled={expired} onClick={() => decide("deny")}>
              거부
            </button>
            <button
              type="button"
              className="primary"
              disabled={expired || obstacle !== null}
              onClick={() => decide("approve")}
            >
              승인
            </button>
          </>
        ) : (
          <>
            <Status request={request} wording={wording} />
            {outcome && (
              <button key="close" type="button" onClick={() => onDismiss(request)}>
                닫기
              </button>
            )}
          </>
        )}
      </footer>
    </article>
  );
});

/** One row whatever happens, so a decision does not move the cards below. */
function TimeRow({ request }: { request: ApprovalRequest }) {
  const { decision, outcome, createdAt, expiresAt, deadline } = request;
  if (decision) {
    return <Row label={decision.kind === "approve" ? "승인" : "거부"}>{clock(decision.at)}</Row>;
  }
  if (outcome?.kind === "expired") return <Row label="만료">{clock(expiresAt)}</Row>;
  if (outcome) return <Row label="요청">{clock(createdAt)}</Row>;
  return (
    <Row label="남은 시간">
      <TimeLeft
        deadline={deadline}
        totalS={(Date.parse(expiresAt) - Date.parse(createdAt)) / 1000}
      />
    </Row>
  );
}

function Status({ request, wording }: { request: ApprovalRequest; wording: Wording }) {
  const kind = request.outcome?.kind ?? "running";
  const [icon, tone] = SIGNS[kind];
  return (
    <p key={kind} className={`status ${tone}`}>
      <Icon name={icon} />
      {statusOf(request, wording)}
    </p>
  );
}

const SIGNS: Readonly<Record<Outcome["kind"] | "running", readonly [IconName, string]>> = {
  running: ["spinner", ""],
  done: ["check", "good"],
  failed: ["alert", "bad"],
  uncertain: ["alert", "unclear"],
  refused: ["ban", "bad"],
  denied: ["x", ""],
  expired: ["clock", ""],
  gone: ["clock", ""],
};

function statusOf({ decision, outcome }: ApprovalRequest, wording: Wording): string {
  switch (outcome?.kind) {
    case undefined:
      return decision?.kind === "approve" ? wording.running : wording.kept;
    case "done":
      return wording.done;
    case "failed":
      return wording.failed;
    case "uncertain":
      return wording.uncertain;
    case "refused":
    case "denied":
      return wording.kept;
    case "expired":
      return wording.expired;
    case "gone":
      return "이미 끝난 요청입니다";
  }
}

function hintFor(request: ApprovalRequest, obstacle: Obstacle): string {
  const { outcome, failedAttempt } = request;
  if (outcome?.kind === "uncertain") {
    return "실행 중에 연결이 끊겼습니다. Orca에서 직접 확인하세요.";
  }
  if (!isWaiting(request)) return "";
  if (obstacle === "server") return "서버에 다시 연결되면 승인할 수 있습니다.";
  if (obstacle === "agent") return "컴퓨터가 연결되면 승인할 수 있습니다.";
  if (failedAttempt === "approve") return "방금은 실행되지 않았습니다. 다시 승인하세요.";
  if (failedAttempt === "deny") return "거부하지 못했습니다. 다시 시도하세요.";
  return "";
}
