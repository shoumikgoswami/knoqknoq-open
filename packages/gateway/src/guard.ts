import { validateToolCall } from "@knoqknoq/core";
import { ProviderError, type ProviderEvent } from "./types";

export const LIMITS = { maxChars: 4000, maxToolCalls: 2, timeoutMs: 25_000 };

/** Strip internal reasoning and tool traces that some models leak into text. */
export function cleanText(s: string): string {
  return s
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<\/?(?:tool_call|tool_response|function_calls?|scratchpad)[^>]*>/gi, "")
    .replace(/^```(?:json)?\s*\{\s*"(?:name|tool)"[\s\S]*?```$/gim, "");
}

/**
 * Wrap any provider stream: bound size, strip reasoning, and drop every tool call that is not one
 * of the three public skills with valid arguments. Rejected calls become a typed error event
 * downstream, never an action. Authorisation still happens again on Knoqknoq regardless.
 */
export async function* guard(
  source: AsyncIterable<ProviderEvent>,
  onReject?: (code: string, detail: string) => void,
): AsyncGenerator<ProviderEvent> {
  let chars = 0;
  let calls = 0;
  let inThink = false;
  for await (const ev of source) {
    if (ev.type === "text") {
      let d = ev.delta;
      // Handle <think> blocks that span chunks.
      if (inThink) {
        const end = d.indexOf("</think>");
        if (end < 0) continue;
        d = d.slice(end + 8);
        inThink = false;
      }
      const open = d.toLowerCase().indexOf("<think>");
      if (open >= 0 && !/<\/think>/i.test(d.slice(open))) { inThink = true; d = d.slice(0, open); }
      d = cleanText(d);
      chars += d.length;
      if (chars > LIMITS.maxChars) throw new ProviderError("TOO_LARGE", "Reply exceeded the size limit.");
      if (d) yield { type: "text", delta: d };
    } else if (ev.type === "tool_call") {
      calls += 1;
      if (calls > LIMITS.maxToolCalls) { onReject?.("TOO_MANY_CALLS", "Too many tool calls in one turn."); continue; }
      const v = validateToolCall({ name: ev.name, arguments: ev.arguments });
      if (!v.ok) { onReject?.(v.code, v.detail); continue; }
      yield { type: "tool_call", ...(ev.id ? { id: ev.id } : {}), name: v.name, arguments: v.args };
    } else {
      yield ev;
    }
  }
}
