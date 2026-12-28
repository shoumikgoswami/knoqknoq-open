import type { ChatMessage, ProviderInput } from "@knoqknoq/gateway";

/**
 * Hermes's API server runs only its own tools and ignores the `tools` a client sends, so Knoqknoq's
 * three public skills reach Hermes as a text protocol instead: the prompt describes them, Hermes ends a
 * reply with a fenced `knoqknoq-action` block, and Knoqknoq turns each block into a tool call. The calls
 * still pass through the same output guard (allowlist and argument schemas) as native tool calls.
 */
export const ACTION_FENCE = "knoqknoq-action";

export function actionInstructions(tools: ProviderInput["tools"]): string {
  if (!tools.length) return "";
  const list = tools.map((t) => `- ${t.name}: ${t.description} Arguments (JSON schema): ${JSON.stringify(t.parameters)}`).join("\n");
  return [
    "",
    "## Actions",
    "You can ask Knoqknoq to run one of these actions for you:",
    list,
    `To run an action, end your reply with a fenced block exactly like this, one block per action, at most two:`,
    "```" + ACTION_FENCE,
    `{"name": "check_availability", "arguments": {"timezone": "Europe/London"}}`,
    "```",
    "In a reply with a block, do not also ask the visitor a question.",
    "The visitor never sees the block. Knoqknoq runs the action and sends you the result in a message that starts with [Knoqknoq action result]. Use only these actions for the visitor's requests. Never claim an action happened before you see its result.",
  ].join("\n");
}

const BLOCK = new RegExp("```[ \\t]*" + ACTION_FENCE + "[ \\t]*\\r?\\n([\\s\\S]*?)```", "gi");

/** Splits a Hermes reply into visible text and the action calls it asked for. Malformed blocks are dropped. */
export function extractActions(content: string): { text: string; calls: { name: string; arguments: unknown }[]; malformed: number } {
  const calls: { name: string; arguments: unknown }[] = [];
  let malformed = 0;
  const text = content.replace(BLOCK, (_m, body: string) => {
    try {
      const j = JSON.parse(body.trim()) as { name?: unknown; arguments?: unknown };
      if (typeof j?.name === "string") calls.push({ name: j.name, arguments: j.arguments ?? {} });
      else malformed += 1;
    } catch { malformed += 1; }
    return "";
  });
  return { text: text.replace(/\n{3,}/g, "\n\n").trim(), calls, malformed };
}

/** Tool results become a plain message Hermes can read, since tool-role messages need a call id it never issued. */
export function foldToolResults(messages: ChatMessage[]): { role: "user" | "assistant"; content: string }[] {
  // An assistant turn that only made calls has no text; Hermes gets the results alone.
  return messages.filter((m) => m.role === "tool" || m.content !== "").map((m) => m.role === "tool"
    ? { role: "user" as const, content: `[Knoqknoq action result: ${m.name ?? "action"}]\n${m.content}` }
    : { role: m.role === "user" ? "user" as const : "assistant" as const, content: m.content });
}

/**
 * Opaque per-agent, per-thread Hermes session id. Sent as X-Hermes-Session-Id (transcript) and
 * X-Hermes-Session-Key (long-term memory scope), so two visitors never share a Hermes session and the
 * owner's machine never learns Knoqknoq's thread ids. Probes get none: they keep no history.
 */
export async function hermesSessionId(session: string): Promise<string | undefined> {
  if (!session || session.endsWith(":probe")) return undefined;
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`knoqknoq-hermes-session:v1|${session}`));
  return `kq_${[...new Uint8Array(d)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}
