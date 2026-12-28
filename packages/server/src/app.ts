import { Hono, type Context } from "hono";
import { z } from "zod";
import { BriefSchema, sha256Hex } from "@knoqknoq/core";
import { reviewBrief, submitBrief } from "./briefs";
import { verifyAction } from "./actions";
import { a2aState, agentCard, mcpTools, openApi, runSkill } from "./doors";
import { hasCalendar } from "./ports";
import type { AgentGate, Ports } from "./ports";
import {
  availability, chatTurn, decide, deleteThread, embedConfig, exportThread, historyFor, issueResumeLink, leaveNote,
  makeCtx, messagesAfter, openThread, ownerReply, redeemResume, setTakeover, unavailableReason, type Ctx, type SseEvent,
} from "./service";
import { currentPolicy } from "./policy";

type Env = { Variables: { ctx: Ctx; gate: AgentGate; host: string } };

const json = (c: Context, body: unknown, status = 200) => c.json(body as any, status as any);
const err = (c: Context, status: number, code: string, message: string, extra: object = {}) => json(c, { code, message, error: { code, message }, ...extra }, status); // top-level for the widget, nested for API clients

export function createApp(ports: Ports) {
  const app = new Hono<Env>();

  // ---- host resolution: fail closed on unknown, unverified or preview hosts ----
  app.use("*", async (c, next) => {
    const host = (c.req.header("host") ?? new URL(c.req.url).host).toLowerCase().split(":")[0]!;
    const gate = await ports.resolveHost(host);
    if (!gate || gate.status === "preview" || !gate.hostnameVerified) return err(c, 404, "NOT_FOUND", "No assistant here.");
    c.set("gate", gate); c.set("host", host); c.set("ctx", makeCtx(ports, gate));
    await next();
  });

  // ---- CORS for the embed: only the owner's allowed origins and the agent's own host ----
  app.use("/api/*", async (c, next) => {
    const origin = c.req.header("origin");
    const gate = c.get("gate");
    const allowed = !origin || origin === `https://${c.get("host")}` || gate.allowedOrigins.includes(origin);
    if (origin && !allowed) return err(c, 403, "ORIGIN_NOT_ALLOWED", "This site is not allowed to embed the assistant.");
    if (origin) {
      c.header("access-control-allow-origin", origin); c.header("vary", "origin");
      c.header("access-control-allow-headers", "content-type, x-device-token, authorization");
      c.header("access-control-allow-methods", "GET, POST, DELETE, OPTIONS");
    }
    if (c.req.method === "OPTIONS") return c.body(null, 204);
    await next();
  });

  const limited = async (c: Context<Env>, key: string, limit: number, windowMs = 60_000) => {
    const ip = c.req.header("cf-connecting-ip") ?? "local";
    return ports.rateLimit(`${c.get("gate").agentId}:${key}:${await sha256Hex(ip)}`, limit, windowMs);
  };

  // ---------------- public chat ----------------
  app.get("/api/embed-config", async (c) => json(c, { ...(await embedConfig(c.get("ctx"))), ...(ports.turnstileSiteKey ? { turnstileSiteKey: ports.turnstileSiteKey } : {}) }));

  const ChatBody = z.object({
    threadId: z.string().max(64).optional(), deviceToken: z.string().max(128).optional(),
    message: z.string().min(1).max(2000), timezone: z.string().max(64).default("UTC"),
  });
  app.post("/api/chat", async (c) => {
    const body = ChatBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return err(c, 422, "INVALID", "Message is required.");
    if (!(await limited(c, "chat", 20))) return err(c, 429, "RATE_LIMITED", "Please slow down.", { retryAfter: 60 });
    if (!body.data.threadId && !(await ports.botCheck(c.req.raw))) return err(c, 403, "BOT_CHECK", "Verification failed.");
    const deviceToken = body.data.deviceToken ?? c.req.header("x-device-token") ?? undefined;
    const stream = chatTurn(c.get("ctx"), { ...body.data, deviceToken });
    return sse(stream);
  });

  app.post("/api/chat/slots", async (c) => {
    if (!hasCalendar(ports)) return err(c, 404, "NOT_FOUND", "Live times are not available.");
    const b = z.object({ timezone: z.string().max(64).default("UTC"), durationMinutes: z.number().int().min(15).max(180).optional() }).safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) return err(c, 422, "INVALID", "Bad request.");
    const reason = unavailableReason(c.get("gate"), ports.now());
    if (reason) return err(c, 503, reason.toUpperCase(), "Unavailable.");
    return json(c, await availability(c.get("ctx"), b.data.timezone, b.data.durationMinutes));
  });

  /** Both steps share the same gate: the visitor's own thread, and requests switched on. */
  const briefGate = async (c: Context<Env>, threadId: string) => {
    const ctx = c.get("ctx");
    const t = await openThread(ctx, threadId, c.req.header("x-device-token"));
    if (!t.ok) return err(c, 403, "FORBIDDEN", "This conversation is not available.");
    if ((await currentPolicy(ctx.owner)).capabilities.requests === "block") {
      await ctx.owner.log({ actor: "visitor", action: "request_blocked", channel: "chat", result: "blocked", at: ports.now() });
      return err(c, 403, "REQUESTS_OFF", "Requests are not being taken here.");
    }
    return null;
  };
  const threadIdOf = z.string().max(64);

  app.post("/api/briefs/review", async (c) => {
    const b = z.object({ threadId: threadIdOf, brief: BriefSchema }).strict().safeParse(await c.req.json().catch(() => null));
    if (!b.success) return err(c, 422, "INVALID", "Check the form and try again.");
    const no = await briefGate(c, b.data.threadId); if (no) return no;
    if (!(await limited(c, "review", 30, 3600_000))) return err(c, 429, "RATE_LIMITED", "Too many requests.");
    return json(c, await reviewBrief(c.get("ctx"), b.data.threadId, b.data.brief));
  });

  app.post("/api/briefs/submit", async (c) => {
    const b = z.object({ threadId: threadIdOf, brief: BriefSchema, reviewToken: z.string().max(200) }).strict().safeParse(await c.req.json().catch(() => null));
    if (!b.success) return err(c, 422, "INVALID", "Check the form and try again.");
    const no = await briefGate(c, b.data.threadId); if (no) return no;
    if (!(await limited(c, "request", 5, 3600_000))) return err(c, 429, "RATE_LIMITED", "Too many requests.");
    const ctx = c.get("ctx");
    const r = await submitBrief(ctx, b.data.threadId, b.data.brief, b.data.reviewToken);
    if (!r.ok) return r.code === "REVIEW_EXPIRED" ? err(c, 410, r.code, "This review has expired. Check your details again.") : err(c, 409, r.code, "Your details changed. Check them again before sharing.");
    const o = r.outcome;
    if (o.requestId) await ctx.threads(b.data.threadId).setMeta(b.data.threadId, { requestId: o.requestId });
    if (o.status === "slot_unavailable") return err(c, 409, "SLOT_UNAVAILABLE", o.message);
    return json(c, { requestId: o.requestId ?? "", status: o.status, message: o.message, ...(o.reference ? { reference: o.reference } : {}) });
  });

  app.post("/api/leave-note", async (c) => {
    const b = z.object({ name: z.string().min(1).max(120), email: z.string().email().max(200), need: z.string().min(3).max(1000) }).safeParse(await c.req.json().catch(() => null));
    if (!b.success) return err(c, 422, "INVALID", "Check the form and try again.");
    if (!(await limited(c, "note", 5, 3600_000))) return err(c, 429, "RATE_LIMITED", "Too many notes.");
    if (!(await ports.botCheck(c.req.raw))) return err(c, 403, "BOT_CHECK", "Verification failed.");
    const o = await leaveNote(c.get("ctx"), b.data);
    // Claim delivery only once stored.
    if (o.status === "requests_off") return err(c, 403, "REQUESTS_OFF", o.message);
    return o.requestId ? json(c, { stored: true, requestId: o.requestId }) : err(c, 422, "NOT_STORED", o.message);
  });

  // ---------------- visitor thread controls ----------------
  const withThread = async (c: Context<Env>) => {
    // The widget identifies a thread by its device token alone. Never create a thread from these routes.
    const threadId = c.req.query("threadId") || undefined;
    const token = c.req.header("x-device-token");
    if (!token) return null;
    const t = await openThread(c.get("ctx"), threadId, token);
    return t.ok ? t.meta : null;
  };
  app.get("/api/thread", async (c) => { const m = await withThread(c); return m ? json(c, { threadId: m.threadId, messages: await historyFor(c.get("ctx"), m) }) : err(c, 403, "FORBIDDEN", "Not available."); });
  app.get("/api/thread/messages", async (c) => { const m = await withThread(c); return m ? json(c, { messages: await messagesAfter(c.get("ctx"), m, c.req.query("after")) }) : err(c, 404, "EXPIRED", "This conversation has expired."); });
  app.get("/api/thread/export", async (c) => { const m = await withThread(c); return m ? json(c, await exportThread(c.get("ctx"), m)) : err(c, 403, "FORBIDDEN", "Not available."); });
  app.delete("/api/thread", async (c) => { const m = await withThread(c); return m ? json(c, await deleteThread(c.get("ctx"), m)) : err(c, 403, "FORBIDDEN", "Not available."); });
  app.post("/api/thread/resume-link", async (c) => { const m = await withThread(c); return m ? json(c, await issueResumeLink(c.get("ctx"), m, c.get("host"))) : err(c, 403, "FORBIDDEN", "Not available."); });
  app.post("/api/thread/resume", async (c) => {
    const b = z.object({ token: z.string().max(200) }).safeParse(await c.req.json().catch(() => null));
    if (!b.success) return err(c, 422, "INVALID", "Bad link.");
    if (!(await limited(c, "resume", 10))) return err(c, 429, "RATE_LIMITED", "Try again shortly.");
    const r = await redeemResume(c.get("ctx"), b.data.token);
    return r ? json(c, r) : err(c, 410, "EXPIRED", "This link has expired. Start a new chat.");
  });

  // ---------------- machine doors (each opt-in by the owner) ----------------
  const door = (name: "mcp" | "a2a" | "rest") => async (c: Context<Env>, next: () => Promise<void>) => {
    const s = await c.get("ctx").owner.settings();
    if (!ports.p1 || !s.access[name] || unavailableReason(c.get("gate"), ports.now())) return err(c, 404, "NOT_FOUND", "This interface is not enabled.");
    if (!(await limited(c, name, 60))) return err(c, 429, "RATE_LIMITED", "Rate limit exceeded.", { retryAfter: 60 });
    await next();
  };
  const caller = async (c: Context<Env>) => (await ports.callerAuth(c.req.raw, c.get("gate").agentId))?.id ?? null;

  // MCP over streamable HTTP (JSON responses)
  app.use("/mcp", door("mcp"));
  app.post("/mcp", async (c) => {
    const m = (await c.req.json().catch(() => null)) as any;
    if (!m || m.jsonrpc !== "2.0") return json(c, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } }, 400);
    const reply = (result: unknown) => json(c, { jsonrpc: "2.0", id: m.id, result });
    const fail = (code: number, message: string) => json(c, { jsonrpc: "2.0", id: m.id, error: { code, message } });
    if (m.method === "initialize") return reply({ protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: `${c.get("gate").ownerName}'s assistant`, version: "1" } });
    if (m.method === "notifications/initialized") return c.body(null, 202);
    if (m.method === "ping") return reply({});
    if (m.method === "tools/list") return reply({ tools: mcpTools() });
    if (m.method === "tools/call") {
      const r = await runSkill(c.get("ctx"), await caller(c), "mcp", m.params?.name, m.params?.arguments ?? {});
      return reply(r.ok
        ? { content: [{ type: "text", text: JSON.stringify(r.result) }] }
        : { isError: true, content: [{ type: "text", text: `${r.code}: ${r.message}` }] });
    }
    return fail(-32601, "Method not found");
  });

  // A2A
  app.get("/.well-known/agent-card.json", async (c) => {
    const s = await c.get("ctx").owner.settings();
    if (!ports.p1 || !s.access.a2a) return err(c, 404, "NOT_FOUND", "This interface is not enabled.");
    return json(c, agentCard(c.get("ctx"), `https://${c.get("host")}`, s.access));
  });
  app.use("/a2a", door("a2a"));
  app.post("/a2a", async (c) => {
    const ctx = c.get("ctx");
    const m = (await c.req.json().catch(() => null)) as any;
    if (!m || m.jsonrpc !== "2.0") return json(c, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } }, 400);
    const callerId = await caller(c);
    const reply = (result: unknown) => json(c, { jsonrpc: "2.0", id: m.id, result });
    const fail = (code: number, message: string) => json(c, { jsonrpc: "2.0", id: m.id, error: { code, message } });
    const task = async (id: string, requestId: string) => {
      const rec = await ctx.owner.getRequest(requestId);
      return { id, kind: "task", status: { state: rec ? a2aState(rec.status) : "failed" } };
    };
    if (m.method === "message/send") {
      const parts: any[] = m.params?.message?.parts ?? [];
      const data = parts.find((p) => p.kind === "data")?.data;
      const text = parts.find((p) => p.kind === "text")?.text;
      const skill = data?.skill ?? (text ? "answer_from_profile" : undefined);
      const args = data?.skill ? data.arguments : { question: text };
      const r = await runSkill(ctx, callerId, "a2a", skill, args ?? {});
      if (!r.ok) return fail(r.code === "AUTH_REQUIRED" ? -32001 : -32602, r.message);
      if (skill === "submit_request" && (r.result as any).requestId) {
        const taskId = ports.id("task");
        await ctx.owner.putTask({ id: taskId, requestId: (r.result as any).requestId, callerId: callerId!, pushUrl: undefined });
        return reply(await task(taskId, (r.result as any).requestId));
      }
      return reply({ kind: "message", role: "agent", parts: [{ kind: "data", data: r.result }] });
    }
    if (m.method === "tasks/get") {
      const t = await ctx.owner.getTask(m.params?.id ?? "");
      if (!t || !callerId || t.callerId !== callerId) return fail(-32001, "Task not found"); // scoped to the originating identity
      return reply(await task(t.id, t.requestId));
    }
    return fail(-32601, "Method not found");
  });

  // REST
  app.get("/openapi.json", async (c) => {
    const s = await c.get("ctx").owner.settings();
    if (!ports.p1 || !s.access.rest) return err(c, 404, "NOT_FOUND", "This interface is not enabled.");
    return json(c, openApi(`https://${c.get("host")}`, c.get("gate").ownerName));
  });
  app.use("/api/v1/*", door("rest"));
  app.get("/api/v1/profile", async (c) => json(c, { ...(await embedConfig(c.get("ctx"))), allowedOrigins: undefined }));
  app.post("/api/v1/ask", async (c) => {
    const r = await runSkill(c.get("ctx"), await caller(c), "rest", "answer_from_profile", await c.req.json().catch(() => ({})));
    return r.ok ? json(c, r.result) : err(c, r.code === "UNAVAILABLE" ? 503 : 422, r.code, r.message);
  });
  app.get("/api/v1/availability", async (c) => {
    const r = await runSkill(c.get("ctx"), await caller(c), "rest", "check_availability", { timezone: c.req.query("timezone") ?? "UTC" });
    return r.ok ? json(c, r.result) : err(c, r.code === "UNAVAILABLE" ? 503 : 422, r.code, r.message);
  });
  app.post("/api/v1/requests", async (c) => {
    const r = await runSkill(c.get("ctx"), await caller(c), "rest", "submit_request", await c.req.json().catch(() => ({})));
    return r.ok ? json(c, r.result, 202) : err(c, r.code === "AUTH_REQUIRED" ? 401 : r.code === "UNAVAILABLE" ? 503 : 422, r.code, r.message);
  });
  app.get("/api/v1/requests/:id", async (c) => {
    const id = await caller(c);
    if (!id) return err(c, 401, "AUTH_REQUIRED", "A verified caller identity is required.");
    const rec = await c.get("ctx").owner.getRequest(c.req.param("id"));
    // Scoped to the originating identity: other callers' requests look absent.
    if (!rec || rec.threadId !== `api:${id}`) return err(c, 404, "NOT_FOUND", "No such request.");
    return json(c, { id: rec.id, status: rec.status });
  });

  // ---------------- owner routes (owner token) ----------------
  const ownerOnly = async (c: Context<Env>, next: () => Promise<void>) => {
    const a = await ports.ownerAuth(c.req.raw);
    if (!a) return err(c, 401, "UNAUTHENTICATED", "Sign in again.");
    if (a.agentId !== c.get("gate").agentId) return err(c, 403, "FORBIDDEN", "Not your site.");
    await next();
  };
  app.use("/api/owner/*", ownerOnly);
  app.use("/api/requests/*", ownerOnly);

  app.get("/api/owner/requests", async (c) => json(c, { requests: await c.get("ctx").owner.listRequests() }));
  app.get("/api/owner/requests/:id", async (c) => {
    const rec = await c.get("ctx").owner.getRequest(c.req.param("id"));
    if (!rec) return err(c, 404, "NOT_FOUND", "No such request.");
    // The owner sees only what the visitor submitted, never the transcript, unless they took over.
    return json(c, { request: rec, contact: await c.get("ctx").owner.getContact(rec.contactId) });
  });
  app.get("/api/owner/activity", async (c) => json(c, { activity: await c.get("ctx").owner.activity() }));

  const Decision = z.discriminatedUnion("action", [
    z.object({ action: z.literal("approve"), slot: z.string().datetime({ offset: true }).optional(), revision: z.number().int() }),
    z.object({ action: z.literal("suggest"), text: z.string().min(1).max(500), revision: z.number().int() }),
    z.object({ action: z.literal("decline"), revision: z.number().int() }),
  ]);
  const applyDecision = async (c: Context<Env>, id: string, b: z.infer<typeof Decision>) => {
    if (b.action === "suggest" && !hasCalendar(ports)) return err(c, 422, "NOT_AVAILABLE", "Suggesting another time is not available yet.");
    if (b.action === "approve" && !b.slot && (await c.get("ctx").calendar.connected()) && (await c.get("ctx").owner.getRequest(id))?.proposedSlots.length) return err(c, 422, "SLOT_REQUIRED", "Pick a time to approve.");
    const ev = b.action === "approve" ? { type: "approve" as const, slot: b.slot ?? "" } : b.action === "suggest" ? { type: "suggest" as const, text: b.text } : { type: "decline" as const };
    const r = await decide(c.get("ctx"), id, ev, b.revision);
    if (r.ok) return json(c, r);
    const status = r.code === "NOT_FOUND" ? 404 : r.code === "STALE_REVISION" ? 409 : 409;
    return err(c, status, r.code, "That request has changed. Review it again.", { request: r.request });
  };
  app.post("/api/requests/:id/decision", async (c) => {
    const b = Decision.safeParse(await c.req.json().catch(() => null));
    return b.success ? applyDecision(c, c.req.param("id"), b.data) : err(c, 422, "INVALID", "Invalid decision.");
  });
  app.post("/api/requests/:id/takeover", async (c) => (await setTakeover(c.get("ctx"), c.req.param("id"), true)) ? json(c, { takeover: true }) : err(c, 404, "NOT_FOUND", "No such request."));
  app.post("/api/requests/:id/handback", async (c) => (await setTakeover(c.get("ctx"), c.req.param("id"), false)) ? json(c, { takeover: false }) : err(c, 404, "NOT_FOUND", "No such request."));
  app.post("/api/requests/:id/reply", async (c) => {
    const b = z.object({ text: z.string().min(1).max(2000) }).safeParse(await c.req.json().catch(() => null));
    if (!b.success) return err(c, 422, "INVALID", "Write a reply first.");
    return (await ownerReply(c.get("ctx"), c.req.param("id"), b.data.text)) ? json(c, { sent: true }) : err(c, 409, "TAKEOVER_REQUIRED", "Step in before replying.");
  });

  // ---------------- signed approval links (Telegram, email) ----------------
  // GET never changes anything, so link previews and scanners cannot approve by accident.
  app.get("/a/:token", async (c) => {
    const v = await verifyAction(ports.secrets.actionSigningKey, c.req.param("token"), ports.now());
    if (!v.ok || (v.action === "suggest" && !hasCalendar(ports))) return c.html(page("This link is not valid or has expired."), 410);
    const rec = await c.get("ctx").owner.getRequest(v.requestId);
    if (!rec) return c.html(page("This request no longer exists."), 404);
    const label = v.action === "approve" ? "Approve" : v.action === "decline" ? "Decline politely" : "Suggest another time";
    const contact = await c.get("ctx").owner.getContact(rec.contactId);
    const details = ([
      ["From", contact && `${contact.name}${contact.company ? ` (${contact.company})` : ""} <${contact.email}>`],
      ["About", rec.kind],
      ["They wrote", rec.need],
      ["Budget", rec.budget],
      ["Preferred times", rec.timing],
      ["Questions", rec.questions?.join("; ")],
    ] as const).flatMap(([k, v2]) => (v2 ? [`<dt><b>${k}</b></dt><dd style="margin:0 0 .5rem">${esc(v2)}</dd>`] : [])).join("");
    return c.html(page(`<p>${esc(label)} this request?</p><dl>${details}</dl><form method="post"><input type="hidden" name="r" value="${rec.revision}">${v.action === "suggest" ? '<label>When suits you? <input name="text" required maxlength="500"></label>' : ""}<button>${esc(label)}</button></form>`));
  });
  app.post("/a/:token", async (c) => {
    const v = await verifyAction(ports.secrets.actionSigningKey, c.req.param("token"), ports.now());
    if (!v.ok || (v.action === "suggest" && !hasCalendar(ports))) return c.html(page("This link is not valid or has expired."), 410);
    const form = await c.req.parseBody();
    const rec = await c.get("ctx").owner.getRequest(v.requestId);
    if (!rec) return c.html(page("This request no longer exists."), 404);
    const ev = v.action === "approve" ? { type: "approve" as const, slot: v.slot || rec.proposedSlots[0] || "" } : v.action === "decline" ? { type: "decline" as const } : { type: "suggest" as const, text: String(form.text ?? "").slice(0, 500) };
    if (ev.type === "approve" && !ev.slot && rec.proposedSlots.length && (await c.get("ctx").calendar.connected())) return c.html(page("This request has no time to approve. Open the dashboard to pick one."), 422);
    // Replays return the prior outcome rather than acting twice.
    // A page opened before the request changed must not act on the new version.
    const seenRevision = Number(form.r);
    const r = await decide(c.get("ctx"), v.requestId, ev, Number.isInteger(seenRevision) && seenRevision > 0 ? seenRevision : undefined);
    if (!r.ok && r.code === "STALE_REVISION") return c.html(page("This request has changed. Open the link again to see the latest version."), 409);
    return c.html(page(r.ok ? `Done. Status: ${esc(r.request.status)}.${r.note ? " " + esc(r.note) : ""}` : `Already handled. Status: ${esc(r.request?.status ?? "unknown")}.`));
  });

  return app;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
const page = (body: string) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Knoqknoq</title><body style="font:16px system-ui;max-width:28rem;margin:4rem auto;padding:0 1rem">${body}`;

function sse(gen: AsyncGenerator<SseEvent>) {
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async pull(ctl) {
      const { value, done } = await gen.next();
      if (done) return ctl.close();
      ctl.enqueue(enc.encode(`event: ${value.event}\ndata: ${JSON.stringify(value.data)}\n\n`));
    },
    async cancel() { await gen.return(undefined as never); },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" } });
}
