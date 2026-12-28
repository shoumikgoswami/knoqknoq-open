import { request } from "node:http";
import { ProviderError, type ChatProvider, type ProviderEvent, type ProviderInput } from "@knoqknoq/gateway";
import { actionInstructions, extractActions, foldToolResults, hermesSessionId } from "./hermes-actions";

export type Send = (body: string, headers: Record<string, string>, signal: AbortSignal) => Promise<{ status: number; body: string }>;

const MAX_RESPONSE = 512 * 1024;

/** Posts to the bridge's socket. The bridge holds the Hermes key and picks the profile. */
export const socketSend = (socketPath: string): Send => (body, headers, signal) => new Promise((resolve, reject) => {
  const req = request({ socketPath, path: "/chat", method: "POST", headers: { "content-type": "application/json", ...headers }, signal }, (res) => {
    let out = "";
    res.setEncoding("utf8");
    res.on("data", (c: string) => { out += c; if (out.length > MAX_RESPONSE) req.destroy(new Error("too large")); });
    res.on("end", () => resolve({ status: res.statusCode ?? 0, body: out }));
    res.on("error", reject);
  });
  req.on("error", reject);
  req.end(body);
});

/** The owner's own Hermes as the model. Never falls back to another model. */
export class HermesProvider implements ChatProvider {
  readonly kind = "hermes" as const;
  constructor(private send: Send, private timeoutMs = 60_000) {}

  async *stream(input: ProviderInput): AsyncGenerator<ProviderEvent> {
    const session = await hermesSessionId(input.session);
    // Hermes ignores client tools, so the skills travel as a text protocol (see hermes-actions.ts).
    const body = JSON.stringify({
      model: "hermes-agent", stream: false,
      messages: [{ role: "system", content: input.system + actionInstructions(input.tools) }, ...foldToolResults(input.messages)],
    });
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const res = await this.send(body, session ? { "x-hermes-session-id": session, "x-hermes-session-key": session } : {}, input.signal ? AbortSignal.any([input.signal, timeout]) : timeout)
      .catch(() => { throw timeout.aborted ? new ProviderError("TIMEOUT", "Hermes took too long.", true) : new ProviderError("UNREACHABLE", "Hermes is unreachable.", true); });
    if (res.status === 401 || res.status === 403) throw new ProviderError("AUTH_REJECTED", "Hermes rejected the credential.");
    if (res.status === 429) throw new ProviderError("UNREACHABLE", "Hermes is busy.", true);
    if (res.status >= 500) throw new ProviderError("UNREACHABLE", "Hermes is unreachable.", true);
    if (res.status !== 200) throw new ProviderError("BAD_PAYLOAD", `Hermes returned ${res.status}.`);
    let parsed: any;
    try { parsed = JSON.parse(res.body); } catch { throw new ProviderError("BAD_PAYLOAD", "Malformed response from Hermes."); }
    const content: unknown = parsed?.choices?.[0]?.message?.content;
    if (typeof content !== "string") throw new ProviderError("BAD_PAYLOAD", "Malformed response from Hermes.");
    // Hermes reports its own failures as a normal reply: a warning line and no tokens used.
    if (content.startsWith("\u26a0") && parsed.usage?.total_tokens === 0) throw new ProviderError("UNREACHABLE", "Hermes has no working model.", true);
    const { text, calls } = extractActions(content);
    if (text) yield { type: "text", delta: text };
    for (const a of calls) yield { type: "tool_call", name: a.name, arguments: a.arguments };
    yield { type: "done" };
  }
}
