import { describe, expect, it } from "vitest";
import { SseParser, readEvents, takeSentences, toEvent } from "../src/chat/sse";

const wire = 'event: thread\ndata: {"threadId":"t1","deviceToken":"d1"}\n\nevent: delta\ndata: {"id":"m1","text":"Hello "}\n\nevent: done\ndata: {"id":"m1"}\n\n';

describe("SSE parsing", () => {
  it("parses whole payloads", () => {
    const evs = new SseParser().push(wire);
    expect(evs.map((e) => e.event)).toEqual(["thread", "delta", "done"]);
  });
  it("handles arbitrary chunk splits and CRLF", () => {
    const text = wire.replace(/\n/g, "\r\n");
    for (let size = 1; size < 12; size++) {
      const p = new SseParser();
      const out = [];
      for (let i = 0; i < text.length; i += size) out.push(...p.push(text.slice(i, i + size)));
      expect(out.map((e) => e.event)).toEqual(["thread", "delta", "done"]);
    }
  });
  it("joins multi-line data, skips comments", () => {
    const [e] = new SseParser().push(": ping\nevent: x\ndata: a\ndata: b\n\n");
    expect(e).toMatchObject({ event: "x", data: "a\nb" });
  });
  it("validates events against the contract", () => {
    expect(toEvent({ event: "delta", data: '{"id":"m","text":"x"}' })).toEqual({ event: "delta", data: { id: "m", text: "x" } });
    expect(toEvent({ event: "delta", data: '{"id":1}' })).toBeNull();
    expect(toEvent({ event: "delta", data: "not json" })).toBeNull();
    expect(toEvent({ event: "mystery", data: "{}" })).toBeNull();
    const card = { event: "card", data: JSON.stringify({ id: "c", card: { kind: "service", title: "T" } }) };
    expect(toEvent(card)?.event).toBe("card");
    expect(toEvent({ event: "card", data: JSON.stringify({ id: "c", card: { kind: "bogus" } }) })).toBeNull();
  });
  it("streams events from a ReadableStream", async () => {
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(enc.encode(wire.slice(0, 30))); c.enqueue(enc.encode(wire.slice(30))); c.close(); } });
    const out = [];
    for await (const e of readEvents(stream)) out.push(e.event);
    expect(out).toEqual(["thread", "delta", "done"]);
  });
  it("takes only complete sentences for aria-live", () => {
    let r = takeSentences("Hello there. How are", 0);
    expect(r.out).toBe("Hello there.");
    r = takeSentences("Hello there. How are you? Fine", r.next);
    expect(r.out).toBe("How are you?");
    r = takeSentences("Hello there. How are you? Fine", r.next, true);
    expect(r.out).toBe("Fine");
    expect(takeSentences("Price is 3.5 dollars", 0).out).toBe("");
  });
});
