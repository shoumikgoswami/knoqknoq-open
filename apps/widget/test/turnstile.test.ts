import { describe, expect, it } from "vitest";
import { createApi } from "../src/chat/api";

const cfg = (extra = {}) => ({ name: "Maya", role: "", status: "", accent: "#5855CA", greeting: "Hi", starters: [], allowedOrigins: [], processorNotice: "", retentionDays: 30, paused: false, available: true, ...extra });
const sse = () => new Response(new ReadableStream({ start(c) { c.close(); } }), { status: 200, headers: { "content-type": "text/event-stream" } });

function harness(config: object, challenge?: (k: string) => Promise<string>) {
  const seen: { path: string; headers: Headers }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    seen.push({ path: url, headers: new Headers(init.headers) });
    if (url.endsWith("/api/embed-config")) return new Response(JSON.stringify(config), { status: 200 });
    if (url.endsWith("/api/chat")) return sse();
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  return { api: createApi(() => undefined, "", f, challenge), seen };
}
const chatBody = (threadId?: string) => ({ threadId, deviceToken: threadId ? "d" : undefined, message: "hi", timezone: "UTC" });

describe("widget bot check", () => {
  it("sends a fresh token on a new thread and on notes, but not on follow-up messages", async () => {
    let n = 0;
    const h = harness(cfg({ turnstileSiteKey: "0xKEY" }), async (k) => { expect(k).toBe("0xKEY"); return `tok${++n}`; });
    await h.api.embedConfig();
    await h.api.chat(chatBody(), new AbortController().signal);
    await h.api.chat(chatBody("t1"), new AbortController().signal);
    await h.api.leaveNote({ name: "A", email: "a@b.co", need: "hello there" });
    const chats = h.seen.filter((s) => s.path.endsWith("/api/chat"));
    expect(chats[0]!.headers.get("cf-turnstile-response")).toBe("tok1");
    expect(chats[1]!.headers.get("cf-turnstile-response")).toBeNull();
    expect(h.seen.find((s) => s.path.endsWith("/api/leave-note"))!.headers.get("cf-turnstile-response")).toBe("tok2");
  });
  it("does nothing when the owner has not enabled it", async () => {
    let called = false;
    const h = harness(cfg(), async () => { called = true; return "x"; });
    await h.api.embedConfig();
    await h.api.chat(chatBody(), new AbortController().signal);
    expect(called).toBe(false);
  });
  it("a blocked challenge becomes a clear error, not a hang", async () => {
    const h = harness(cfg({ turnstileSiteKey: "0xKEY" }), async () => { throw new Error("turnstile-timeout"); });
    await h.api.embedConfig();
    await expect(h.api.chat(chatBody(), new AbortController().signal)).rejects.toMatchObject({ status: 403, code: "BOT_CHECK" });
    expect(h.seen.some((s) => s.path.endsWith("/api/chat"))).toBe(false); // nothing was sent without a token
  });
});
