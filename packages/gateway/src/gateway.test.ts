import { describe, expect, it } from "vitest";
import { FakeProvider, OpenAICompatProvider, ProviderError, guard, type ProviderEvent } from "./index";

async function collect(it: AsyncIterable<ProviderEvent>) {
  const out: ProviderEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}
const input = { system: "s", messages: [{ role: "user" as const, content: "hi" }], tools: [], session: "site:thread" };

const sse = (...chunks: unknown[]) =>
  new Response(new ReadableStream({ start(c) { for (const k of chunks) c.enqueue(new TextEncoder().encode(`data: ${typeof k === "string" ? k : JSON.stringify(k)}\n\n`)); c.close(); } }), { status: 200 });

describe("guard", () => {
  it("drops tool calls outside the public contract", async () => {
    const rejected: string[] = [];
    const src = new FakeProvider([[
      { type: "tool_call", name: "book_slot", arguments: {} },
      { type: "tool_call", name: "check_availability", arguments: { timezone: "Asia/Kolkata" } },
      { type: "done" },
    ]]).stream(input);
    const out = await collect(guard(src, (c) => rejected.push(c)));
    expect(out.filter((e) => e.type === "tool_call")).toHaveLength(1);
    expect(rejected).toEqual(["UNKNOWN_TOOL"]);
  });
  it("strips reasoning blocks, even across chunks", async () => {
    const src = new FakeProvider([[
      { type: "text", delta: "Hi <think>secret plan" }, { type: "text", delta: " more</think> there" }, { type: "done" },
    ]]).stream(input);
    const text = (await collect(guard(src))).filter((e) => e.type === "text").map((e: any) => e.delta).join("");
    expect(text).toBe("Hi  there");
    expect(text).not.toContain("secret");
  });
  it("rejects oversized replies", async () => {
    const src = new FakeProvider([[{ type: "text", delta: "x".repeat(5000) }]]).stream(input);
    await expect(collect(guard(src))).rejects.toMatchObject({ code: "TOO_LARGE" });
  });
  it("limits tool calls per turn", async () => {
    const call = { type: "tool_call" as const, name: "check_availability", arguments: {} };
    const out = await collect(guard(new FakeProvider([[call, call, call]]).stream(input)));
    expect(out.filter((e) => e.type === "tool_call")).toHaveLength(2);
  });
});

describe("OpenAICompatProvider", () => {
  const mk = (fetchImpl: typeof fetch) => new OpenAICompatProvider({ kind: "hosted", baseUrl: "https://x.test/v1", apiKey: "k", model: "m", fetch: fetchImpl });
  it("streams text and assembles a tool call", async () => {
    const p = mk(async () => sse(
      { choices: [{ delta: { content: "Hel" } }] }, { choices: [{ delta: { content: "lo" } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "check_availability", arguments: "{\"timezone\":" } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "\"UTC\"}" } }] } }] }, "[DONE]"));
    const out = await collect(p.stream(input));
    expect(out.filter((e) => e.type === "text").map((e: any) => e.delta).join("")).toBe("Hello");
    expect(out.find((e) => e.type === "tool_call")).toMatchObject({ name: "check_availability", arguments: { timezone: "UTC" } });
  });
  it("sends no redirect-following, the session id, and the fixed model", async () => {
    let init: any;
    const p = mk(async (_u, i) => { init = i; return sse("[DONE]"); });
    await collect(p.stream(input));
    expect(init.redirect).toBe("manual"); // Workers reject "error"; "manual" still does not follow
    expect(JSON.parse(init.body).model).toBe("m");
    expect(init.headers["x-session-id"]).toBe("site:thread");
  });
  it("maps auth, server and network failures to safe codes", async () => {
    await expect(collect(mk(async () => new Response("no", { status: 401 })).stream(input))).rejects.toMatchObject({ code: "AUTH_REJECTED" });
    await expect(collect(mk(async () => new Response("no", { status: 503 })).stream(input))).rejects.toMatchObject({ code: "UNREACHABLE", retryable: true });
    await expect(collect(mk(async () => { throw new TypeError("net"); }).stream(input))).rejects.toBeInstanceOf(ProviderError);
  });
  it("rejects malformed tool arguments", async () => {
    const p = mk(async () => sse({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "submit_request", arguments: "{oops" } }] } }] }));
    await expect(collect(p.stream(input))).rejects.toMatchObject({ code: "BAD_PAYLOAD" });
  });
});
