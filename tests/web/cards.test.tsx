/** What really is on the page: a warning that nobody sees protects nobody. */
import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { GrantLength, PendingView } from "../../src/interfaces/dashboard/contract.ts";
import { Grants } from "../../web/components/grants.tsx";
import { RequestCard } from "../../web/components/request-card.tsx";
import { type ApprovalRequest, answered, decided, reconcile } from "../../web/state/requests.ts";
import { at, pendingView, rm } from "./support.ts";

const SEND = ["agent", "send", "--id=a", "--text=x"];
const READ = { at: at(22, 8, 57).toISOString(), hold: null };

const textOf = (node: ReactNode) =>
  renderToStaticMarkup(node)
    .replaceAll(/<[^>]*>/g, "|")
    .replaceAll(/\|+/g, "|");

function cardOf(
  rest: Partial<PendingView>,
  change: (request: ApprovalRequest) => ApprovalRequest = (request) => request,
): string {
  const pending = [pendingView("do-0001", { argv: SEND, ...rest })];
  const snapshot = { pending, activity: [], grants: [], agent: null };
  const [request] = reconcile([], snapshot, performance.now());
  return textOf(
    <RequestCard
      request={change(request as ApprovalRequest)}
      obstacle={null}
      prompt={undefined}
      othersWait={false}
      onDecide={() => {}}
      onDismiss={() => {}}
    />,
  );
}

describe("a request", () => {
  test("shows the warning above the buttons, and offers what may be allowed", () => {
    const card = cardOf({ grant: "day", read: READ });
    const [warning, longer] = [
      card.indexOf("다른 사람의 글을 읽었습니다"),
      card.indexOf("|계속 허용|"),
    ];
    expect(warning).toBeGreaterThan(0);
    expect(longer).toBeGreaterThan(warning);
    expect(card).toContain("길어도 하루 동안 묻지 않고 실행합니다");
  });

  test("offers nothing longer while the caller works on others' text, and says why", () => {
    const card = cardOf({ grant: null, read: { at: null, hold: "reading" } });
    expect(card).toContain(
      "지금 다른 사람의 글을 처리하고 있습니다. 그래서 이번만 허용할 수 있습니다",
    );
    expect(card).toContain("|이번만 허용|");
    for (const longer of ["|계속 허용|", "|1시간 허용|"]) expect(card).not.toContain(longer);
  });

  test("warns about a removal as well, and about nothing when nothing was read", () => {
    expect(cardOf({ argv: rm("fix-43"), read: READ })).toContain("다른 사람의 글을 읽었습니다");
    expect(cardOf({ grant: "hour" })).not.toContain("글을 읽었");
  });

  test("says when only this once counted, although more was wanted", () => {
    const ending = (granted: boolean) =>
      cardOf({ grant: "day", read: READ }, (request) =>
        answered(
          decided(request, "approve", 5),
          {
            status: "executed",
            id: request.id,
            argv: request.argv,
            body: { ok: true, exit: 0, stdout: "", stderr: "", ms: 1 },
            granted,
          },
          [],
        ),
      );
    expect(ending(false)).toContain("이번 한 번만 허용했습니다");
    expect(ending(true)).not.toContain("이번 한 번만 허용했습니다");
  });
});

test("a running permission says what ends it, as far as anybody notices", () => {
  const running = (length: GrantLength) =>
    textOf(
      <Grants
        grants={[
          {
            label: "chat",
            givenBy: "cli",
            length,
            expiresAt: at(22, 9).toISOString(),
            expiresIn: 600,
            deadline: performance.now() + 600_000,
          },
        ]}
        onEnd={async () => true}
      />,
    );
  expect(running("day")).toContain("다른 사람의 글을 읽으면 끝나고 다시 묻습니다");
  // Without a relay an hour is the most there is, and nobody notices what is read.
  expect(running("hour")).not.toContain("읽으면");
  for (const length of ["hour", "day"] as const) {
    expect(running(length)).toContain("삭제와 터미널 입력은 언제나 묻습니다");
  }
});
