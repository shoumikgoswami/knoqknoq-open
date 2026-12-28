import { sseEventSchema, type SseEvent } from "../contract";

export interface RawSse { event: string; data: string; id?: string }

/** Incremental server-sent-events parser (handles CRLF, multi-line data, comments, split chunks). */
export class SseParser {
  private buf = "";
  private event = "";
  private data: string[] = [];
  private id: string | undefined;

  push(chunk: string): RawSse[] {
    this.buf += chunk;
    const out: RawSse[] = [];
    let idx: number;
    while ((idx = this.buf.search(/\r\n|\n|\r/)) !== -1) {
      const m = /\r\n|\n|\r/.exec(this.buf)!;
      // A lone trailing \r may be the first half of \r\n: wait for more input.
      if (m[0] === "\r" && idx === this.buf.length - 1) break;
      const line = this.buf.slice(0, idx);
      this.buf = this.buf.slice(idx + m[0].length);
      this.line(line, out);
    }
    return out;
  }

  private line(line: string, out: RawSse[]) {
    if (line === "") {
      if (this.data.length) out.push({ event: this.event || "message", data: this.data.join("\n"), id: this.id });
      this.event = "";
      this.data = [];
      return;
    }
    if (line.startsWith(":")) return;
    const c = line.indexOf(":");
    const field = c === -1 ? line : line.slice(0, c);
    let value = c === -1 ? "" : line.slice(c + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") this.event = value;
    else if (field === "data") this.data.push(value);
    else if (field === "id") this.id = value;
  }
}

/** Validate one raw event against the contract. Unknown or malformed events return null. */
export function toEvent(raw: RawSse): SseEvent | null {
  let data: unknown;
  try { data = JSON.parse(raw.data); } catch { return null; }
  const r = sseEventSchema.safeParse({ event: raw.event, data });
  return r.success ? r.data : null;
}

export async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  const p = new SseParser();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const raw of p.push(dec.decode(value, { stream: true }))) {
        const e = toEvent(raw);
        if (e) yield e;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/** Return complete sentences from `text` beyond `from`, and the new offset. For aria-live announcements. */
export function takeSentences(text: string, from: number, final = false): { out: string; next: number } {
  const rest = text.slice(from);
  const re = /[\s\S]*?[.!?\u3002](?=\s|$)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rest))) last = m.index + m[0].length;
  if (final) last = rest.length;
  return { out: rest.slice(0, last).trim(), next: from + last };
}
