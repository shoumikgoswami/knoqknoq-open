import { z } from "zod";
import {
  embedConfigSchema, exportSchema, messagesResponseSchema, requestResponseSchema, reviewResponseSchema, type Review,
  resumeLinkResponseSchema, resumeResponseSchema, slotsResponseSchema,
  type ChatRequest, type EmbedConfig, type LeaveNote, type Brief,
} from "../contract";

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}

export interface Api {
  embedConfig(): Promise<EmbedConfig>;
  chat(body: ChatRequest, signal: AbortSignal): Promise<ReadableStream<Uint8Array>>;
  slots(timezone: string, durationMinutes?: number): Promise<z.infer<typeof slotsResponseSchema>>;
  reviewBrief(threadId: string, brief: Brief): Promise<Review>;
  submitBrief(threadId: string, brief: Brief, reviewToken: string): Promise<z.infer<typeof requestResponseSchema>>;
  exportThread(): Promise<string>;
  deleteThread(): Promise<void>;
  resumeLink(): Promise<string>;
  resume(token: string): Promise<z.infer<typeof resumeResponseSchema>>;
  leaveNote(n: LeaveNote): Promise<void>;
  messages(after?: string): Promise<z.infer<typeof messagesResponseSchema>>;
}

/** `challenge` returns a one-time bot-check token for a site key. Only called when the edge advertises one. */
export type Challenge = (siteKey: string) => Promise<string>;

export function createApi(getToken: () => string | undefined, base = "", f: typeof fetch = (...a) => fetch(...a), challenge?: Challenge): Api {
  let siteKey: string | undefined;
  /** Headers proving a human is present. Empty when the owner has not enabled the check. */
  async function botHeaders(): Promise<Record<string, string>> {
    if (!siteKey || !challenge) return {};
    try { return { "cf-turnstile-response": await challenge(siteKey) }; } catch { throw new ApiError(403, "We could not verify your browser. Reload the page and try again.", "BOT_CHECK"); }
  }
  async function call(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    const t = getToken();
    if (t) headers.set("x-device-token", t);
    if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    let res: Response;
    try {
      res = await f(base + path, { ...init, headers, credentials: "omit" });
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      throw new ApiError(0, "network");
    }
    if (!res.ok) {
      let code: string | undefined;
      let msg = res.statusText;
      try { const j = (await res.json()) as { code?: string; message?: string }; code = j.code; msg = j.message ?? msg; } catch { /* no body */ }
      throw new ApiError(res.status, msg, code);
    }
    return res;
  }
  const json = async <T extends z.ZodTypeAny>(p: string, s: T, init?: RequestInit): Promise<z.infer<T>> => {
    const r = await call(p, init);
    return s.parse(await r.json());
  };
  const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
  return {
    async embedConfig() { const c = await json("/api/embed-config", embedConfigSchema); siteKey = c.turnstileSiteKey; return c; },
    async chat(body, signal) {
      const bot = body.threadId ? {} : await botHeaders(); // only a new thread is challenged
      const r = await call("/api/chat", { ...post(body), signal, headers: { accept: "text/event-stream", ...bot } });
      if (!r.body) throw new ApiError(0, "no-stream");
      return r.body;
    },
    slots: (timezone, durationMinutes) => json("/api/chat/slots", slotsResponseSchema, post({ timezone, durationMinutes })),
    reviewBrief: (threadId, brief) => json("/api/briefs/review", reviewResponseSchema, post({ threadId, brief })),
    submitBrief: (threadId, brief, reviewToken) => json("/api/briefs/submit", requestResponseSchema, post({ threadId, brief, reviewToken })),
    exportThread: async () => (await call("/api/thread/export")).text(),
    async deleteThread() { await call("/api/thread", { method: "DELETE" }); },
    resumeLink: async () => (await json("/api/thread/resume-link", resumeLinkResponseSchema, { method: "POST" })).url,
    resume: (token) => json("/api/thread/resume", resumeResponseSchema, post({ token })),
    async leaveNote(n) { await call("/api/leave-note", { ...post(n), headers: await botHeaders() }); },
    messages: (after) => json("/api/thread/messages" + (after ? `?after=${encodeURIComponent(after)}` : ""), messagesResponseSchema),
  };
}

export { exportSchema };
