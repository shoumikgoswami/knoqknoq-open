import { ProviderError, type ChatProvider, type ProviderEvent, type ProviderInput } from "./types";
import { LIMITS } from "./guard";

export interface CompatOptions {
  kind: "hosted" | "hermes";
  baseUrl: string; // e.g. https://openrouter.ai/api/v1
  apiKey: string;
  model: string;
  fetch?: typeof fetch;
  extraBody?: Record<string, unknown>;
  extraHeaders?: Record<string, string>;
  timeoutMs?: number;
}

/**
 * POST {base}/chat/completions with streaming. Used for OpenRouter and for Hermes's
 * OpenAI-compatible API server (subject to compatibility testing against a real instance).
 * Search and unrelated tools are never sent. The session identity is derived server-side.
 */
export class OpenAICompatProvider implements ChatProvider {
  readonly kind: "hosted" | "hermes";
  constructor(private o: CompatOptions) { this.kind = o.kind; }

  async *stream(input: ProviderInput): AsyncGenerator<ProviderEvent> {
    const f = this.o.fetch ?? fetch;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.o.timeoutMs ?? LIMITS.timeoutMs);
    input.signal?.addEventListener("abort", () => ctl.abort());

    let res: Response;
    try {
      res = await f(`${this.o.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        redirect: "manual", // never follow redirects to another host
        signal: ctl.signal,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.o.apiKey}`,
          "x-session-id": input.session,
          ...this.o.extraHeaders,
        },
        body: JSON.stringify({
          model: this.o.model,
          stream: true,
          user: input.session,
          messages: [{ role: "system", content: input.system }, ...input.messages.map(wireMessage)],
          tools: input.tools.map((t) => ({ type: "function", function: t })),
          ...this.o.extraBody,
        }),
      });
    } catch (e: any) {
      clearTimeout(timer);
      if (e?.name === "AbortError") throw new ProviderError("TIMEOUT", "Provider timed out.", true);
      throw new ProviderError("UNREACHABLE", "Provider unreachable.", true);
    }

    if (res.status === 401 || res.status === 403) { clearTimeout(timer); throw new ProviderError("AUTH_REJECTED", "Provider rejected the credential."); }
    if (!res.ok || !res.body) { clearTimeout(timer); throw new ProviderError(res.status >= 500 ? "UNREACHABLE" : "BAD_PAYLOAD", `Provider returned ${res.status}.`, res.status >= 500); }

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const calls = new Map<number, { id: string; name: string; args: string }>();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "[DONE]") continue;
          let j: any;
          try { j = JSON.parse(data); } catch { throw new ProviderError("BAD_PAYLOAD", "Malformed stream chunk."); }
          const delta = j?.choices?.[0]?.delta;
          if (typeof delta?.content === "string" && delta.content) yield { type: "text", delta: delta.content };
          for (const tc of delta?.tool_calls ?? []) {
            const cur = calls.get(tc.index ?? 0) ?? { id: "", name: "", args: "" };
            if (tc.id) cur.id = tc.id;
            if (tc.function?.name) cur.name = tc.function.name;
            if (tc.function?.arguments) cur.args += tc.function.arguments;
            calls.set(tc.index ?? 0, cur);
          }
        }
      }
    } finally { clearTimeout(timer); }

    for (const c of calls.values()) {
      let args: unknown = {};
      try { args = c.args ? JSON.parse(c.args) : {}; } catch { throw new ProviderError("BAD_PAYLOAD", "Malformed tool arguments."); }
      yield { type: "tool_call", ...(c.id ? { id: c.id } : {}), name: c.name, arguments: args };
    }
    yield { type: "done" };
  }
}

/** The OpenAI wire shape: a tool result must follow the assistant turn that made the call, matched by id. */
function wireMessage(m: ProviderInput["messages"][number]) {
  if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
  if (m.toolCalls?.length) {
    return { role: "assistant", content: m.content || null, tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.arguments) } })) };
  }
  return { role: m.role, content: m.content };
}

/** Hosted gateway via OpenRouter. Requests zero-data-retention routing; see the retention check. */
export function hostedProvider(opts: { apiKey: string; model: string; fetch?: typeof fetch }): OpenAICompatProvider {
  return new OpenAICompatProvider({
    kind: "hosted",
    baseUrl: "https://openrouter.ai/api/v1",
    apiKey: opts.apiKey,
    model: opts.model,
    fetch: opts.fetch,
    // Spec: require eligible endpoints under the retention policy, no web search or plugins.
    extraBody: { provider: { zdr: true, data_collection: "deny", allow_fallbacks: true }, plugins: [] },
  });
}
