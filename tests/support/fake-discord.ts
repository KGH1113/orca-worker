/** Stands in for Discord's webhook API: records every request and answers like Discord does. */
import type { Fetch } from "../../src/infrastructure/notifications/discord-notifier.ts";
import type { WebhookMessage } from "../../src/infrastructure/notifications/messages.ts";

export const WEBHOOK_TOKEN = "w".repeat(68);
export const WEBHOOK_URL = `https://discord.com/api/webhooks/123456789012345678/${WEBHOOK_TOKEN}`;

interface DiscordRequest {
  readonly method: string;
  readonly url: string;
  readonly body: WebhookMessage;
}

export function fakeDiscord() {
  const requests: DiscordRequest[] = [];
  /** What the next requests fail with, in order. */
  const failures: (number | "network")[] = [];
  const discord = { requests, failures, delayMs: 0, fetch: undefined as unknown as Fetch };
  discord.fetch = async (url, init) => {
    requests.push({ method: init.method ?? "", url, body: JSON.parse(String(init.body)) });
    const id = String(requests.length);
    const failure = failures.shift();
    if (discord.delayMs > 0) await Bun.sleep(discord.delayMs);
    if (failure === "network") {
      throw Object.assign(new Error(`cannot reach ${url}`), { code: "ConnectionRefused" });
    }
    if (failure) return Response.json({ message: "no", retry_after: 0.001 }, { status: failure });
    return Response.json({ id });
  };
  return discord;
}
