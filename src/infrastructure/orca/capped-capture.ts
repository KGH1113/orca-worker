import { sleep } from "../../shared/time.ts";

/** Collects a stream up to `limit` bytes; anything past the limit is read and discarded. */
export function capture(stream: ReadableStream<Uint8Array>, limit: number) {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  const ended = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        const room = limit - size;
        if (value.length > room) truncated = true;
        if (room <= 0) continue;
        const kept = value.subarray(0, room);
        chunks.push(kept);
        size += kept.length;
      }
    } catch {
      // Cancelled after the drain timeout.
    }
  })();
  return {
    /** Waits at most `ms` for the stream to end, then returns what arrived. */
    async finish(ms: number): Promise<{ text: string; truncated: boolean }> {
      await Promise.race([ended, sleep(ms)]);
      reader.cancel().catch(() => undefined);
      return { text: new TextDecoder().decode(Buffer.concat(chunks)), truncated };
    },
  };
}
