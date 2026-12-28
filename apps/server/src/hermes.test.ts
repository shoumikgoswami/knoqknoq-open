import { describe, expect, it } from "vitest";
import { TOOL_DEFS } from "@knoqknoq/core";
import type { ProviderEvent, ProviderInput } from "@knoqknoq/gateway";
import { HermesProvider, type Send } from "./hermes";

const input: ProviderInput = { system: "Be brief.", messages: [{ role: "user", content: "hi" }], tools: TOOL_DEFS, session: "agent_1:th_1" };
const reply = (content: string, total_tokens = 10) => JSON.stringify({ choices: [{ message: { content } }], usage: { total_tokens } });
async function run(send: Send) {
  const out: ProviderEvent[] = [];
  for await (const e of new HermesProvider(send).stream(input)) out.push(e);
  return out;
}

describe("Hermes as the model", () => {
  it("describes the actions in text and turns a fenced block into a call", async () => {
    let sent: any, headers: Record<string, string> = {};
    const out = await run(async (body, h) => { sent = JSON.parse(body); headers = h; return { status: 200, body: reply('Sure.\n```knoqknoq-action\n{"name":"check_availability","arguments":{"timezone":"UTC"}}\n```') }; });
    expect(sent.tools).toBeUndefined();
    expect(sent.messages[0].content).toContain("check_availability");
    expect(headers["x-hermes-session-id"]).toMatch(/^kq_/);
    expect(out).toEqual([{ type: "text", delta: "Sure." }, { type: "tool_call", name: "check_availability", arguments: { timezone: "UTC" } }, { type: "done" }]);
  });

  it("reports an outage instead of showing Hermes's own warning to a visitor", async () => {
    await expect(run(async () => ({ status: 200, body: reply("\u26a0 No model provider", 0) }))).rejects.toMatchObject({ code: "UNREACHABLE" });
    await expect(run(async () => ({ status: 401, body: "" }))).rejects.toMatchObject({ code: "AUTH_REJECTED" });
    await expect(run(async () => { throw new Error("ENOENT"); })).rejects.toMatchObject({ code: "UNREACHABLE" });
  });
});
