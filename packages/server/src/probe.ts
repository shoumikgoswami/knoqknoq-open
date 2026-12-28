import { ProviderError } from "@knoqknoq/gateway";
import type { AgentGate, Ports } from "./ports";

/**
 * A real round trip through the site's model, outside any visitor thread: nothing is stored and no
 * tools are offered. Used by the owner's test of the assistant.
 */
export type ProbeOutcome =
  | { ok: true; reply: string }
  | { ok: false; code: ProviderError["code"]; message: string; retryable: boolean };

export async function probeProvider(ports: Ports, gate: AgentGate, system: string, text: string, timeoutMs = 25_000): Promise<ProbeOutcome> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let reply = "";
  try {
    for await (const ev of ports.provider(gate).stream({ system, messages: [{ role: "user", content: text }], tools: [], session: `${gate.agentId}:probe`, signal: ctl.signal })) {
      if (ev.type === "text") reply += ev.delta;
    }
  } catch (e) {
    if (e instanceof ProviderError) return { ok: false, code: e.code, message: e.message, retryable: e.retryable };
    throw e;
  } finally {
    clearTimeout(timer);
  }
  return reply.trim() ? { ok: true, reply: reply.trim().slice(0, 2000) } : { ok: false, code: "BAD_PAYLOAD", message: "The assistant answered with nothing.", retryable: true };
}
