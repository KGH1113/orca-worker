import { memo } from "react";
import type { Snapshot } from "../../src/interfaces/dashboard/contract.ts";
import { clock, dayLabel } from "../lib/time.ts";
import { Row } from "./rows.tsx";
import { Said } from "./said.tsx";

/** The computer whose agent is connected. */
export const Computer = memo(function Computer({ agent }: { agent: Snapshot["agent"] }) {
  return (
    <section className="computer" aria-labelledby="computer-title">
      <h2 id="computer-title" className="label">
        컴퓨터
      </h2>
      {agent ? (
        <dl className="group">
          <Row label="이름">
            <Said>{agent.label}</Said>
          </Row>
          <Row label="호스트">
            <Said>{agent.host}</Said>
          </Row>
          <Row label="연결">{since(agent.connectedAt)}</Row>
          <Row label="버전">{agent.version}</Row>
        </dl>
      ) : (
        <p className="group empty">연결된 컴퓨터가 없습니다</p>
      )}
    </section>
  );
});

function since(at: string): string {
  const day = dayLabel(at, Date.now());
  return `${day === "오늘" ? "" : `${day} `}${clock(at)}부터`;
}
