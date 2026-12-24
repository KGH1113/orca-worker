/**
 * Stands in for the relay on a local port, keeping to its side of the HTTP contract: it records
 * every request, repeats a decision until the request is reported as ended, and can misbehave.
 */
import { isRecord } from "../../src/shared/json.ts";

export const RELAY_TOKEN = `relay-${"r".repeat(42)}`;

export interface RelayRequest {
  readonly id: string;
  readonly requested_by: string;
  readonly title: string;
  readonly fields: readonly { readonly name: string; readonly value: string }[];
  readonly expires_at: number;
  readonly can_grant: boolean;
  readonly grant_length?: string;
  readonly complete: boolean;
}

export interface RelayDecision {
  readonly id: string;
  readonly expires_at: number;
  readonly decision: string;
}

export interface RelayEnded {
  readonly id: string;
  readonly expires_at: number;
  readonly outcome: string;
  readonly by: string | null;
  readonly granted?: boolean;
}

interface Hit {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | null;
}

/** An answer a test gives instead of the proper one. */
export type Fault = number | "garbage" | "hang" | "stall";

type Route = "approvals" | "decisions" | "ended" | "exposure";

const APPROVAL = ["id", "requested_by", "title", "fields", "expires_at", "can_grant", "complete"];
const ENDED = ["id", "expires_at", "outcome", "by"];

/** Like the relay, which refuses a body with anything missing or unknown in it. */
function hasFields(
  body: unknown,
  required: readonly string[],
  optional: Record<string, unknown[]>,
) {
  if (!isRecord(body)) return false;
  const known = Object.entries(body).every(
    ([key, value]) => required.includes(key) || optional[key]?.includes(value),
  );
  return known && required.every((key) => key in body);
}

export function fakeRelay() {
  const hits: Hit[] = [];
  const requests: RelayRequest[] = [];
  const ended: RelayEnded[] = [];
  const decisions: RelayDecision[] = [];
  /** What the next requests to a route fail with, in order. */
  const faults: Record<Route, Fault[]> = { approvals: [], decisions: [], ended: [], exposure: [] };
  const wake = new Set<() => void>();
  let server: ReturnType<typeof Bun.serve> | undefined;
  let port = 0;

  const relay = {
    hits,
    requests,
    ended,
    decisions,
    faults,
    memberTextAt: null as unknown,
    stoppedAt: null as unknown,
    hold: null as unknown,
    get url() {
      return `http://127.0.0.1:${port}`;
    },
    get settings() {
      return { url: relay.url, token: RELAY_TOKEN };
    },
    start() {
      server = Bun.serve({ hostname: "127.0.0.1", port, idleTimeout: 0, fetch: handle });
      port = server.port ?? 0;
    },
    async stop() {
      await server?.stop(true);
      server = undefined;
    },
    /** The owner presses a button. */
    decide(request: { id: string; expires_at: number }, decision: string) {
      const { id, expires_at } = request;
      decisions.push({ id, expires_at, decision });
      for (const resolve of wake) resolve();
    },
    count(path: string) {
      return hits.filter((hit) => hit.path === path).length;
    },
  };

  const open = () =>
    decisions.filter(
      (one) => !ended.some(({ id, expires_at }) => id === one.id && expires_at === one.expires_at),
    );

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const authorization = request.headers.get("authorization");
    hits.push({ method: request.method, path, authorization });
    if (authorization !== `Bearer ${RELAY_TOKEN}`) return new Response(null, { status: 401 });

    const route = path.split("/").at(-1) as Route;
    const body = request.method === "POST" ? await request.json() : undefined;
    const refused = () => Response.json({ error: "Invalid request" }, { status: 400 });
    const fault = faults[route]?.shift();
    if (typeof fault === "number") return Response.json({ ok: false }, { status: fault });
    if (fault === "garbage") return new Response("<html>oops</html>");
    if (fault === "hang") return new Promise<Response>(() => undefined);
    // The headers arrive, the rest never does.
    if (fault === "stall") {
      return new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array([123])) }));
    }

    switch (path) {
      case "/orca/approvals":
        if (!hasFields(body, APPROVAL, { grant_length: ["hour", "day"] })) return refused();
        requests.push(body as RelayRequest);
        return Response.json({ ok: true });
      case "/orca/approvals/ended":
        if (!hasFields(body, ENDED, { granted: [true, false] })) return refused();
        ended.push(body as RelayEnded);
        return Response.json({ ok: true });
      case "/orca/exposure":
        return Response.json({
          member_text_at: relay.memberTextAt,
          stopped_at: relay.stoppedAt,
          hold: relay.hold,
        });
      case "/orca/approvals/decisions": {
        if (open().length === 0) {
          const made = Promise.withResolvers<void>();
          wake.add(made.resolve);
          const timer = setTimeout(made.resolve, Number(url.searchParams.get("wait")) * 1000);
          await made.promise;
          clearTimeout(timer);
          wake.delete(made.resolve);
        }
        return Response.json({ decisions: open() });
      }
      default:
        return new Response(null, { status: 404 });
    }
  }

  relay.start();
  return relay;
}

export type FakeRelay = ReturnType<typeof fakeRelay>;
