/** Approval requests as Discord messages: one per request, edited when it ends. */
import { describe, expect, test } from "bun:test";
import type { ApprovalEnding } from "../../src/application/ports/approval-notifier.ts";
import type { NotifySettings } from "../../src/application/server/settings.ts";
import type { PendingApproval } from "../../src/domain/approval.ts";
import { NEVER_EXPOSED } from "../../src/domain/exposure.ts";
import { LineLogger } from "../../src/infrastructure/logging/line-logger.ts";
import { SecretRedactor } from "../../src/infrastructure/logging/secret-redactor.ts";
import {
  DiscordNotifier,
  webhookSecrets,
} from "../../src/infrastructure/notifications/discord-notifier.ts";
import { fakeDiscord, WEBHOOK_TOKEN, WEBHOOK_URL } from "../support/fake-discord.ts";

const START = 1_800_000_000_000;
const SETTINGS: NotifySettings = {
  webhookUrl: WEBHOOK_URL,
  mentionUserId: "100000000000000001",
  dashboardUrl: "http://100.64.0.12:47831/dashboard",
};

function request(id: string, ...flags: string[]): PendingApproval {
  return {
    id,
    argv: ["worktree", "rm", "--worktree", `path:/home/me/orca/workspaces/shop/${id}`, ...flags],
    place: null,
    read: NEVER_EXPOSED,
    grant: null,
    epoch: 0,
    requestedBy: "assistant",
    requestedTimeoutS: null,
    createdAt: START,
    expiresAt: START + 600_000,
  };
}

function setup(settings: NotifySettings | null = SETTINGS) {
  const discord = fakeDiscord();
  const logs: string[] = [];
  const clock = { now: START };
  const notifier = new DiscordNotifier({
    settings: () => settings,
    now: () => clock.now,
    logger: new LineLogger(new SecretRedactor(() => webhookSecrets(settings)), (line) =>
      logs.push(line),
    ),
    fetch: discord.fetch,
    retryDelaysMs: [1, 1],
  });
  return { discord, logs, clock, notifier };
}

describe("messages", () => {
  test("a waiting request says what is removed, by whom, until when, and where to decide", async () => {
    const { discord, notifier } = setup();
    notifier.waiting(request("rm-0001", "--delete-branch"));
    await notifier.settle(1000);
    const [post] = discord.requests;
    expect(post).toMatchObject({ method: "POST", url: `${WEBHOOK_URL}?wait=true` });
    expect(post?.body.content).toBe(
      "<@100000000000000001> 워크트리 삭제 승인 요청: `shop/rm-0001`",
    );
    expect(post?.body.allowed_mentions).toEqual({ parse: [], users: ["100000000000000001"] });
    const [embed] = post?.body.embeds ?? [];
    expect(embed?.description).toContain("(http://100.64.0.12:47831/dashboard)");
    expect(embed?.footer).toEqual({ text: "rm-0001" });
    const fields = Object.fromEntries(embed?.fields.map(({ name, value }) => [name, value]) ?? []);
    expect(fields).toEqual({
      "요청한 쪽": "`assistant`",
      만료: "<t:1800000600:R>",
      "지우는 것": "작업 폴더, 터미널, 에이전트, 병합된 브랜치",
      "남는 것": "병합되지 않은 브랜치와 커밋",
      "커밋 안 한 변경": "있으면 지우지 않음",
    });
    // The path above the repo folder would tell Discord the user name.
    expect(JSON.stringify(post?.body)).not.toContain("/home/me");
  });

  test("each ending edits the same message, without another ping", async () => {
    const endings: [ApprovalEnding, string][] = [
      [{ kind: "done", approver: "dashboard" }, "승인해서 실행했습니다"],
      [{ kind: "failed", approver: "cli" }, "실패했습니다"],
      [{ kind: "unclear", approver: "cli" }, "확인하지 못했습니다"],
      [{ kind: "refused", approver: "cli" }, "허용되지 않아"],
      [{ kind: "denied", approver: "dashboard" }, "거부해서"],
      [{ kind: "expired" }, "시간이 지나"],
      [{ kind: "dropped" }, "서버가 멈춰"],
    ];
    for (const [ending, text] of endings) {
      const { discord, notifier } = setup();
      const item = request("rm-0002");
      notifier.waiting(item);
      notifier.ended(item, ending);
      await notifier.settle(1000);
      const edit = discord.requests[1];
      expect(edit).toMatchObject({ method: "PATCH", url: `${WEBHOOK_URL}/messages/1` });
      expect(edit?.body.embeds[0]?.description).toContain(text);
      expect(edit?.body.content).toBe("워크트리 삭제 승인 요청: `shop/rm-0002`");
      expect(edit?.body.allowed_mentions).toEqual({ parse: [] });
      expect(discord.requests).toHaveLength(2);
    }
  });

  test("any other request shows what would be done, as the caller wrote it and as code", async () => {
    const { discord, notifier } = setup();
    const text = "[x](http://evil)\n```@everyone";
    const argv = ["agent", "send", "--id", "a1", "--text", text, "--now"];
    notifier.waiting({ ...request("do-0004"), argv, place: "shop / wt1" });
    await notifier.settle(1000);
    const body = discord.requests[0]?.body;
    expect(body?.content).toBe("<@100000000000000001> 승인 요청: 에이전트에게 메시지 보내기");
    const fields = Object.fromEntries(
      body?.embeds[0]?.fields.map(({ name, value }) => [name, value]) ?? [],
    );
    expect(fields).toMatchObject({
      위치: "`shop / wt1`",
      "보낼 글": "```\n[x](http://evil)\n'''@everyone\n```",
      "실행 옵션": "`하던 일에 바로 끼어듭니다`",
    });
  });

  test("a long request still fits in one Discord message", async () => {
    const { discord, notifier } = setup();
    const long = "x".repeat(3000);
    const argv = ["worktree", "create", "--repo=id:r", "--name=n", `--prompt=${long}`];
    argv.push(`--model=${long}`, `--comment=${long}`);
    notifier.waiting({ ...request("do-0005"), argv, place: long.slice(0, 200) });
    await notifier.settle(1000);
    const embed = discord.requests[0]?.body.embeds[0];
    const size = [embed?.description, embed?.footer?.text].concat(
      embed?.fields.flatMap(({ name, value }) => [name, value]),
    );
    expect(size.join("").length).toBeLessThanOrEqual(6000);
    for (const { value } of embed?.fields ?? []) expect(value.length).toBeLessThanOrEqual(1024);
  });

  test("names from callers stay plain text", async () => {
    const { discord, notifier } = setup({ ...SETTINGS, mentionUserId: null, dashboardUrl: null });
    const argv = ["worktree", "rm", "--worktree", "path:/w/shop/`@everyone` [x](http://evil)"];
    notifier.waiting({ ...request("rm-0003"), argv, requestedBy: "a`b" });
    await notifier.settle(1000);
    const body = discord.requests[0]?.body;
    expect(body?.content.match(/`/g)).toHaveLength(2);
    expect(body?.allowed_mentions).toEqual({ parse: [] });
    expect(body?.embeds[0]?.fields[0]?.value).toBe("`a'b`");
    expect(body?.embeds[0]?.description).toContain("orca-worker approve rm-0003");
  });

  test("requests that come in together ping once", async () => {
    const { discord, clock, notifier } = setup();
    for (const id of ["rm-000a", "rm-000b"]) notifier.waiting(request(id));
    clock.now += 61_000;
    notifier.waiting(request("rm-000c"));
    await notifier.settle(1000);
    const pinged = discord.requests.map(({ body }) => body.content.startsWith("<@"));
    expect(pinged).toEqual([true, false, true]);
  });

  test("without a webhook nothing is sent", async () => {
    const { discord, notifier } = setup(null);
    const item = request("rm-0004");
    notifier.waiting(item);
    notifier.ended(item, { kind: "expired" });
    await notifier.settle(1000);
    expect(discord.requests).toEqual([]);
  });
});

describe("delivery", () => {
  test("the edit waits for a slow post and goes to that message", async () => {
    const { discord, notifier } = setup();
    discord.delayMs = 30;
    const item = request("rm-0005");
    notifier.waiting(item);
    notifier.ended(item, { kind: "denied", approver: "cli" });
    expect(discord.requests).toHaveLength(1);
    await notifier.settle(1000);
    expect(discord.requests.map(({ method }) => method)).toEqual(["POST", "PATCH"]);
  });

  test("a busy Discord is tried again; a deleted webhook is not", async () => {
    const busy = setup();
    busy.discord.failures.push(429, 503);
    busy.notifier.waiting(request("rm-0006"));
    await busy.notifier.settle(1000);
    expect(busy.discord.requests).toHaveLength(3);
    expect(busy.logs).toEqual([]);

    const gone = setup();
    gone.discord.failures.push(404);
    const item = request("rm-0007");
    gone.notifier.waiting(item);
    gone.notifier.ended(item, { kind: "expired" });
    await gone.notifier.settle(1000);
    expect(gone.discord.requests).toHaveLength(1);
    expect(gone.logs.join("")).toContain("approval notice not delivered: HTTP 404");
  });

  test("the URL stays out of the log, whatever goes wrong", async () => {
    const { discord, logs, notifier } = setup();
    discord.failures.push("network", "network", "network");
    notifier.waiting(request("rm-0008"));
    await notifier.settle(1000);
    expect(discord.requests).toHaveLength(3);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("ConnectionRefused");
    expect(logs[0]).not.toContain(WEBHOOK_TOKEN);
  });

  test("settling does not wait for a Discord that never answers", async () => {
    const { discord, notifier } = setup();
    discord.delayMs = 60_000;
    notifier.waiting(request("rm-0009"));
    const startedAt = performance.now();
    await notifier.settle(50);
    expect(performance.now() - startedAt).toBeLessThan(1000);
  });

  test("the test message is posted and edited", async () => {
    const { discord, notifier } = setup();
    expect(await notifier.test(SETTINGS)).toBe(true);
    expect(discord.requests.map(({ method }) => method)).toEqual(["POST", "PATCH"]);
    discord.failures.push(401);
    expect(await notifier.test(SETTINGS)).toBe(false);
  });
});
