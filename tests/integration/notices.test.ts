/** Approval requests announced by a running server. Discord never gets in the way of the gate. */
import { afterAll, describe, expect, test } from "bun:test";
import { fakeDiscord, WEBHOOK_TOKEN, WEBHOOK_URL } from "../support/fake-discord.ts";
import {
  cleanup,
  credential,
  Harness,
  serverDocument,
  TOKEN,
  until,
  writeConfig,
} from "../support/harness.ts";

afterAll(cleanup);

const notify = { discord_webhook: WEBHOOK_URL };

async function withDiscord(
  body: (h: Harness, discord: ReturnType<typeof fakeDiscord>) => Promise<void>,
) {
  const discord = fakeDiscord();
  const h = await Harness.start({ server: { notify }, fetch: discord.fetch });
  try {
    await body(h, discord);
  } finally {
    await h.stop();
  }
}

const requestRm = async (h: Harness) =>
  (await h.run(["worktree", "rm", "--worktree", `path:${h.l.worktree}`])).json.pending as string;
const lastText = (discord: ReturnType<typeof fakeDiscord>) =>
  discord.requests.at(-1)?.body.embeds[0]?.description ?? "";

describe("notices", () => {
  test("a request is announced and its message follows what becomes of it", () =>
    withDiscord(async (h, discord) => {
      const approved = await requestRm(h);
      expect(discord.requests).toHaveLength(1);
      expect(discord.requests[0]?.body.embeds[0]?.footer?.text).toBe(approved);
      await h.server.approvals.approve(approved, "cli");
      await until(() => discord.requests.length === 2, 2000, "the edit");
      expect(discord.requests[1]).toMatchObject({
        method: "PATCH",
        url: `${WEBHOOK_URL}/messages/1`,
      });
      expect(lastText(discord)).toBe("승인해서 실행했습니다");

      h.server.approvals.deny(await requestRm(h), "dashboard");
      await until(() => discord.requests.length === 4, 2000, "the edit");
      expect(lastText(discord)).toBe("거부해서 실행하지 않았습니다");

      h.behave({ exit: 1 });
      await h.server.approvals.approve(await requestRm(h), "cli");
      await until(() => discord.requests.length === 6, 2000, "the edit");
      expect(lastText(discord)).toBe("승인했지만 실행에 실패했습니다");

      await requestRm(h);
      h.clockOffsetMs = 600_000;
      h.server.approvals.sweep();
      await until(() => discord.requests.length === 8, 2000, "the edit");
      expect(lastText(discord)).toBe("시간이 지나 실행하지 않았습니다");
    }));

  test("commands that need no approval, and requests that were refused, are not announced", () =>
    withDiscord(async (h, discord) => {
      expect((await h.run(["status"])).status).toBe(200);
      const refused = await h.run(["worktree", "rm", "--worktree", `path:${h.l.outside}`]);
      expect(refused.status).toBe(403);
      expect(discord.requests).toHaveLength(0);
    }));

  test("a request of a token that has to ask is announced with what it would do", () =>
    withDiscord(async (h, discord) => {
      const tokens = [{ ...credential("primary", TOKEN), access: "ask" }];
      writeConfig(h.configFile, serverDocument(h.l, { notify, tokens }));
      expect(h.server.reload().ok).toBe(true);
      await h.run(["worktree", "create", "--repo=id:repo-1", "--name=x"]);
      expect(discord.requests[0]?.body.content).toBe("승인 요청: 워크트리 만들기");
      expect(discord.requests[0]?.body.embeds[0]?.fields).toContainEqual({
        name: "이름",
        value: "`x`",
      });
    }));

  test("an approval that could not run yet leaves the message as it is", () =>
    withDiscord(async (h, discord) => {
      const id = await requestRm(h);
      await h.agent?.stop(0);
      await until(() => !h.server.gateway.connected, 3000, "disconnect");
      expect(await h.server.approvals.approve(id, "cli")).toMatchObject({ kept: true });
      expect(discord.requests).toHaveLength(1);
    }));

  test(
    "a Discord that hangs or refuses changes nothing for the caller or the approval",
    () =>
      withDiscord(async (h, discord) => {
        discord.delayMs = 60_000;
        const startedAt = performance.now();
        const id = await requestRm(h);
        expect(id).toMatch(/^rm-/);
        expect(await h.server.approvals.approve(id, "cli")).toMatchObject({ status: "executed" });
        expect(performance.now() - startedAt).toBeLessThan(2000);

        discord.delayMs = 0;
        discord.failures.push(404);
        expect(await h.server.approvals.approve(await requestRm(h), "cli")).toMatchObject({
          status: "executed",
        });
        await until(() => h.logs.some((line) => line.includes("HTTP 404")), 2000, "the log line");
      }),
    15_000,
  );

  test("stopping the server tells which requests are gone", async () => {
    const discord = fakeDiscord();
    const h = await Harness.start({ server: { notify }, fetch: discord.fetch });
    await requestRm(h);
    await h.stop();
    expect(lastText(discord)).toBe("서버가 멈춰 요청이 취소됐습니다");
  });

  test("the URL is a secret: not in logs, /health or errors; a reload can take it away", () =>
    withDiscord(async (h, discord) => {
      const argv = ["worktree", "create", "--repo=id:repo-1", "--name=x"];
      // Pasted into a command it also reaches the agent, which does not know this webhook.
      expect((await h.run([...argv, `--comment=${WEBHOOK_URL}`])).status).toBe(200);
      expect((await h.run([...argv, `--comment=${WEBHOOK_TOKEN}`])).status).toBe(200);
      const health = await h.request("GET", "/health", { token: TOKEN });
      expect(h.everything()).not.toContain(WEBHOOK_URL);
      expect(h.everything()).toContain("--comment=[REDACTED]");
      expect(health.text + h.logs.join("")).not.toContain(WEBHOOK_TOKEN);
      expect(JSON.stringify(h.auditEntries())).not.toContain(WEBHOOK_TOKEN);

      const broken = { discord_webhook: WEBHOOK_URL.replace("discord.com", "discord.example") };
      writeConfig(h.configFile, serverDocument(h.l, { notify: broken }));
      const reload = h.server.reload();
      expect(reload).toMatchObject({ ok: false });
      expect(JSON.stringify(reload) + h.logs.join("")).not.toContain(WEBHOOK_TOKEN);

      writeConfig(h.configFile, serverDocument(h.l));
      expect(h.server.reload().ok).toBe(true);
      await requestRm(h);
      expect(discord.requests).toHaveLength(0);
    }));
});
