/** What the page shows of a request, from the server's snapshots and answers. */
import { describe, expect, test } from "bun:test";
import type { Activity, ApprovalResult } from "../../src/interfaces/dashboard/contract.ts";
import { runningGrants } from "../../web/state/grants.ts";
import {
  type ApprovalRequest,
  answered,
  decided,
  isSettledWell,
  isWaiting,
  reconcile,
} from "../../web/state/requests.ts";
import { event, pendingView, rm } from "./support.ts";

const A = pendingView("rm-000a");
const B = pendingView("rm-000b");

function next(
  shown: readonly ApprovalRequest[],
  pending: readonly (typeof A)[],
  activity: readonly Activity[] = [],
) {
  return reconcile(shown, { pending, activity, grants: [], agent: null }, 1000);
}
const only = (requests: readonly ApprovalRequest[]) => requests[0] as ApprovalRequest;
const waiting = () => only(next([], [A]));
const approved = () => decided(waiting(), "approve", 5);
const report = { ok: true, exit: 0, stdout: "{}", stderr: "", ms: 9 };
const executed = (body: object): ApprovalResult => ({
  status: "executed",
  id: A.id,
  argv: A.argv,
  body: { ...report, ...body },
});

describe("snapshots", () => {
  test("a new request goes last, and an ended one keeps its place", () => {
    const first = next([], [A]);
    expect(only(first)).toMatchObject({ id: A.id, deadline: 601_000 });
    const both = next(first, [A, B]);
    expect(both.map(({ id }) => id)).toEqual([A.id, B.id]);
    expect(both[0]).toBe(only(first));
    expect(next(both, [B]).map(({ id }) => id)).toEqual([A.id, B.id]);
  });

  test("nothing changes its identity when nothing changed", () => {
    const shown = next([], [A, B]);
    expect(next(shown, [A, B], [event("run")])).toBe(shown);
  });

  test("an id used again is another request", () => {
    const again = { ...A, createdAt: B.expiresAt };
    const shown = next(next([], [A]), [again]);
    expect(shown.map(isWaiting)).toEqual([false, true]);
  });

  test("a request that ended elsewhere ends the way the log says", () => {
    const log = (name: Activity["event"], rest: Partial<Activity> = {}) => [
      event("run"),
      event(name, { pending: A.id, ...rest }),
      event("pending", { pending: A.id }),
    ];
    const cases: [Activity[], string | undefined, object][] = [
      [log("approve", { exit: 0, outcome: "ran" }), "approve", { kind: "done" }],
      [log("approve", { exit: 1 }), "approve", { kind: "failed", output: "종료 코드 1" }],
      [
        log("approve", { exit: 1, outcome: "orca unavailable" }),
        "approve",
        { kind: "failed", output: "컴퓨터나 Orca가 응답하지 않음" },
      ],
      [log("approve", { outcome: "result lost" }), "approve", { kind: "uncertain" }],
      [log("approve", { outcome: "timeout" }), "approve", { kind: "uncertain" }],
      [
        log("approve", { outcome: "agent busy" }),
        "approve",
        { kind: "refused", reason: "agent busy" },
      ],
      [log("denied"), "deny", { kind: "denied" }],
      [log("denied", { outcome: "--x" }), "approve", { kind: "refused", reason: "--x" }],
      [log("expired"), undefined, { kind: "expired" }],
      [log("rejected"), undefined, { kind: "gone" }],
      [[], undefined, { kind: "gone" }],
    ];
    for (const [activity, decision, outcome] of cases) {
      const request = only(next([waiting()], [], activity));
      expect(request.decision?.kind).toBe(decision as "approve");
      expect(request.outcome).toEqual(outcome as { kind: "done" });
    }
  });

  test("a request the server put back waits again", () => {
    const gone = next([waiting()], []);
    expect(only(gone).outcome).toEqual({ kind: "gone" });
    expect(only(next(gone, [A]))).toMatchObject({ outcome: null, failedAttempt: null });

    const unanswered = answered(approved(), null, []);
    expect(unanswered.outcome).toEqual({ kind: "uncertain" });
    const back = only(next([unanswered], [A]));
    expect(isWaiting(back)).toBe(true);
    expect(back.failedAttempt).toBe("approve");
  });

  test("an older snapshot does not undo an answer", () => {
    const done = answered(approved(), executed({}), []);
    expect(only(next([done], [A]))).toBe(done);
  });

  test("a late result settles what was uncertain", () => {
    const lost = event("approve", { pending: A.id, outcome: "result lost" });
    const uncertain = next([waiting()], [], [lost]);
    const checked = event("late_result", { pending: A.id, outcome: "timeout" });
    expect(next(uncertain, [], [checked, lost])).toBe(uncertain);
    const late = event("late_result", { pending: A.id, outcome: "ran", exit: 0 });
    const settled = only(next(uncertain, [], [late, lost]));
    expect(settled.outcome).toEqual({ kind: "done" });
    expect(settled.decision).toEqual(only(uncertain).decision);
  });

  test("the decision shown is the one that counted", () => {
    const unanswered = answered(approved(), null, []);
    const denied = event("denied", { pending: A.id });
    expect(only(next([unanswered], [], [denied]))).toMatchObject({
      decision: { kind: "deny" },
      outcome: { kind: "denied" },
    });
    const ran = event("approve", { pending: A.id, exit: 0 });
    expect(only(next([unanswered], [], [ran])).decision).toEqual({ kind: "approve", at: 5 });
  });
});

describe("answers", () => {
  test("an executed command shows orca's own message when it failed", () => {
    expect(answered(approved(), executed({}), []).outcome).toEqual({ kind: "done" });
    const message = "Failed to delete worktree. ?? notes.txt";
    for (const failure of [
      { stdout: JSON.stringify({ ok: false, error: { message } }) },
      { stderr: message, stdout: "{}" },
      { stdout: message },
    ]) {
      const { outcome } = answered(approved(), executed({ ok: false, exit: 1, ...failure }), []);
      expect(outcome).toEqual({ kind: "failed", output: message });
    }
  });

  test("whatever may have run is uncertain, never failed", () => {
    const { id, argv } = A;
    const timeout = executed({ ok: false, exit: null, error: "timeout" });
    for (const answer of [null, timeout, { status: "unknown", id, argv } as const]) {
      expect(answered(approved(), answer, []).outcome).toEqual({ kind: "uncertain" });
    }
  });

  test("a decision without effect can be made again", () => {
    const kept = {
      status: "not_executed",
      id: A.id,
      error: "orca unavailable",
      kept: true,
    } as const;
    expect(answered(approved(), kept, [])).toMatchObject({
      decision: null,
      outcome: null,
      failedAttempt: "approve",
    });
    const denied = decided(waiting(), "deny", 5);
    expect(answered(denied, null, [])).toMatchObject({ decision: null, failedAttempt: "deny" });
  });

  test("a refused approval names the reason; a missing request is looked up in the log", () => {
    const refused = {
      status: "not_executed",
      id: A.id,
      error: "argument not allowed",
      detail: "path outside repo allowlist",
      kept: false,
    } as const;
    expect(answered(approved(), refused, []).outcome).toEqual({
      kind: "refused",
      reason: refused.detail,
    });
    const denied = [event("denied", { pending: A.id, argv: rm(A.id) })];
    const missing = answered(waiting(), { status: "not_found", id: A.id }, denied);
    expect(missing).toMatchObject({ decision: { kind: "deny" }, outcome: { kind: "denied" } });
  });
});

test("a longer permission that did not take is said, and the card stays", () => {
  const done = answered(approved(), executed({}), []);
  expect(done.onlyOnce).toBe(false);
  expect(isSettledWell(done)).toBe(true);
  expect(answered(approved(), { ...executed({}), granted: true } as ApprovalResult, [])).toEqual(
    done,
  );
  const once = answered(approved(), { ...executed({}), granted: false } as ApprovalResult, []);
  expect(once).toMatchObject({ onlyOnce: true, outcome: { kind: "done" } });
  expect(isSettledWell(once)).toBe(false);
});

test("a grant keeps its countdown until it is given again", () => {
  const grant = {
    label: "arlo",
    givenBy: "dashboard",
    length: "hour",
    expiresAt: "2026-12-22T11:42:00Z",
    expiresIn: 3600,
  } as const;
  const first = runningGrants([], [grant], 1000);
  expect(first[0]?.deadline).toBe(3_601_000);
  expect(runningGrants(first, [{ ...grant, expiresIn: 3500 }], 9000)).toBe(first);
  const again = { ...grant, expiresAt: "2026-12-22T12:00:00Z" };
  expect(runningGrants(first, [again], 9000)[0]?.deadline).toBe(3_609_000);
  expect(runningGrants(first, [], 9000)).toEqual([]);
});
