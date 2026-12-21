import { memo } from "react";
import { baseName, duration, targetOf } from "../lib/format.ts";
import type { Decision } from "../state/store.ts";

interface DecisionCardProps {
  readonly decision: Decision;
  readonly onDismiss: (key: number) => void;
}

export const DecisionCard = memo(function DecisionCard({ decision, onDismiss }: DecisionCardProps) {
  const { tone, text } = summarize(decision);
  const { result } = decision;
  const body = result?.status === "executed" ? result.body : null;
  return (
    <article className={`card decision ${tone}`} aria-busy={result === null}>
      <header>
        <h3>{baseName(targetOf(decision.argv))}</h3>
        {result && (
          <button type="button" className="quiet" onClick={() => onDismiss(decision.key)}>
            닫기
          </button>
        )}
      </header>
      <p role="status">{text}</p>
      {body?.stdout && <pre>{body.stdout}</pre>}
      {body?.stderr && <pre>{body.stderr}</pre>}
    </article>
  );
});

type Tone = "busy" | "good" | "bad" | "neutral";

function summarize({ kind, result }: Decision): { tone: Tone; text: string } {
  if (!result) return { tone: "busy", text: kind === "approve" ? "실행 중…" : "거부하는 중…" };
  switch (result.status) {
    case "executed": {
      const { ok, exit, ms, error } = result.body;
      if (ok) return { tone: "good", text: `실행했습니다. (${duration(ms)})` };
      return {
        tone: "bad",
        text: `실행했지만 실패했습니다. (${error ?? `exit ${exit}`}, ${duration(ms)})`,
      };
    }
    case "unknown":
      return {
        tone: "bad",
        text: "실행 중에 에이전트 연결이 끊겨 결과를 모릅니다. worktree list로 확인하세요.",
      };
    case "not_executed":
      if (result.kept) {
        return {
          tone: "neutral",
          text: "에이전트가 연결돼 있지 않아 실행하지 않았습니다. 요청은 아직 대기 중입니다.",
        };
      }
      return result.error === "not found or expired"
        ? { tone: "neutral", text: "이미 만료됐거나 처리된 요청입니다. 실행하지 않았습니다." }
        : { tone: "bad", text: `실행하지 않았습니다. (${result.detail ?? result.error})` };
    case "denied":
      return { tone: "neutral", text: "거부했습니다. 아무것도 실행하지 않았습니다." };
    case "not_found":
      return { tone: "neutral", text: "이미 만료됐거나 처리된 요청입니다." };
    case "failed":
      return {
        tone: "bad",
        text:
          kind === "approve"
            ? "응답을 받지 못했습니다. 실행됐을 수 있으니 최근 활동을 확인하세요."
            : "거부하지 못했습니다. 다시 시도하세요.",
      };
  }
}
