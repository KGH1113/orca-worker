import { memo, useLayoutEffect, useRef, useState } from "react";
import { countdown, until } from "../lib/time.ts";
import { subjectParticle } from "../lib/wording.ts";
import { useExpired, useSecondsLeft } from "../state/countdown.ts";
import type { RunningGrant } from "../state/grants.ts";
import { Said } from "./said.tsx";

type End = (label: string) => Promise<boolean>;

/** Who may act without asking right now, and the way to take that back. */
export const Grants = memo(function Grants(props: { grants: readonly RunningGrant[]; onEnd: End }) {
  if (props.grants.length === 0) return null;
  return (
    <section className="grants" aria-label="묻지 않고 실행 중">
      <ul>
        {props.grants.map((grant) => (
          <Grant key={`${grant.label} ${grant.expiresAt}`} grant={grant} onEnd={props.onEnd} />
        ))}
      </ul>
      <p className="note">
        {props.grants.some(({ length }) => length === "day") &&
          "다른 사람의 글을 읽으면 끝나고 다시 묻습니다. "}
        삭제와 터미널 입력은 언제나 묻습니다.
      </p>
    </section>
  );
});

function Grant({ grant, onEnd }: { grant: RunningGrant; onEnd: End }) {
  const { label, expiresAt, deadline } = grant;
  const [state, setState] = useState<"idle" | "ending" | "failed">("idle");
  const item = useRef<HTMLLIElement>(null);
  const over = useExpired(deadline);

  // When the line goes away under the keyboard, the keyboard moves to what comes next.
  useLayoutEffect(() => {
    const line = item.current;
    return () => {
      if (!line?.contains(document.activeElement)) return;
      document.getElementById("requests-title")?.focus({ preventScroll: true });
    };
  }, []);

  if (over) return null;
  const end = async () => {
    item.current?.focus({ preventScroll: true });
    setState("ending");
    if (!(await onEnd(label))) setState("failed");
  };
  return (
    <li ref={item} tabIndex={-1}>
      <p>
        <Said>{label}</Said>
        {subjectParticle(label)} {until(expiresAt, Date.now())}까지 묻지 않고 실행할 수 있습니다
        <Left deadline={deadline} />
      </p>
      <button type="button" disabled={state === "ending"} onClick={end}>
        지금 끝내기
      </button>
      <p className="problem" role="alert">
        {state === "failed" && "끝내지 못했습니다. 다시 시도하세요."}
      </p>
    </li>
  );
}

/** Kept separate so that only this re-renders every second. */
function Left({ deadline }: { deadline: number }) {
  return <span className="left">{countdown(useSecondsLeft(deadline))}</span>;
}
