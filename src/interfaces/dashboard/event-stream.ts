import type { Signal } from "../../shared/concurrency.ts";

const MAX_STREAMS = 32;
const HEARTBEAT_MS = 15_000;
/** Bursts of changes (one approval touches queue, audit and agent) become one message. */
const COALESCE_MS = 16;
/** A client this many messages behind is gone or stuck. */
const MAX_BACKLOG = 64;

const encoder = new TextEncoder();
const HEARTBEAT = encoder.encode(": ping\n\n");

interface Stream {
  readonly controller: ReadableStreamDefaultController<Uint8Array>;
  readonly alive: () => boolean;
}

/**
 * Server-sent events for the dashboard. Every message is a complete snapshot, serialized once and
 * shared by all clients, so a client that missed messages is up to date after the next one.
 */
export class EventStream {
  private readonly streams = new Set<Stream>();
  private readonly unsubscribe: () => void;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly heartbeat: ReturnType<typeof setInterval>;

  constructor(
    changes: Signal,
    private readonly snapshot: () => string,
  ) {
    this.unsubscribe = changes.subscribe(() => this.schedule());
    this.heartbeat = setInterval(() => this.broadcast(HEARTBEAT), HEARTBEAT_MS);
  }

  /** `alive` is asked before every message; the stream ends once it returns false. */
  open(alive: () => boolean): Response | null {
    if (this.streams.size >= MAX_STREAMS) return null;
    let stream: Stream | undefined;
    const body = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          stream = { controller, alive };
          this.streams.add(stream);
          controller.enqueue(this.message());
        },
        cancel: () => {
          if (stream) this.streams.delete(stream);
        },
      },
      { highWaterMark: 1 },
    );
    return new Response(body, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  }

  /** Ends streams whose session is gone. */
  prune(): void {
    for (const stream of this.streams) {
      if (!stream.alive()) this.end(stream);
    }
  }

  stop(): void {
    this.unsubscribe();
    clearInterval(this.heartbeat);
    clearTimeout(this.flushTimer);
    for (const stream of this.streams) this.end(stream);
  }

  private schedule(): void {
    if (this.streams.size === 0 || this.flushTimer !== undefined) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      this.broadcast(this.message());
    }, COALESCE_MS);
  }

  private message(): Uint8Array {
    // JSON.stringify never emits raw newlines, so one data line is enough.
    return encoder.encode(`data: ${this.snapshot()}\n\n`);
  }

  private broadcast(chunk: Uint8Array): void {
    for (const stream of this.streams) {
      if (!stream.alive() || (stream.controller.desiredSize ?? 0) < -MAX_BACKLOG) {
        this.end(stream);
        continue;
      }
      try {
        stream.controller.enqueue(chunk);
      } catch {
        this.streams.delete(stream);
      }
    }
  }

  private end(stream: Stream): void {
    this.streams.delete(stream);
    try {
      stream.controller.close();
    } catch {
      // Already closed.
    }
  }
}
