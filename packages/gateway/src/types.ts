export interface ChatMessage {
  role: "user" | "assistant" | "tool";
  content: string;
  name?: string;
  /** On a tool result: the id of the call it answers. */
  toolCallId?: string;
  /** On an assistant turn: the calls it made. Required before their results can be sent back. */
  toolCalls?: { id: string; name: string; arguments: unknown }[];
}

export interface ProviderInput {
  system: string;
  messages: ChatMessage[];
  tools: readonly { name: string; description: string; parameters: unknown }[];
  /** Opaque per-site, per-thread identity. Never caller-supplied. */
  session: string;
  signal?: AbortSignal;
}

export type ProviderEvent =
  | { type: "text"; delta: string }
  | { type: "tool_call"; id?: string; name: string; arguments: unknown }
  | { type: "done"; usage?: { units: number } };

export type FailureCode =
  | "TIMEOUT" | "UNREACHABLE" | "AUTH_REJECTED" | "BAD_PAYLOAD" | "UNSUPPORTED_TOOL" | "RETENTION_NOT_ENFORCED" | "TOO_LARGE";

export class ProviderError extends Error {
  constructor(public code: FailureCode, message: string, public retryable = false) { super(message); }
}

/** One assistant per site. The server picks the provider; callers never can. */
export interface ChatProvider {
  readonly kind: "hosted" | "hermes" | "fake";
  stream(input: ProviderInput): AsyncIterable<ProviderEvent>;
}
