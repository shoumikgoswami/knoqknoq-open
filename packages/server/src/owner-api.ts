/**
 * The internal owner API. The web app's route handlers call it on behalf of a signed-in owner; nothing
 * else may. It works for an agent in any status (preview, live, paused), unlike the public routes.
 *
 *   /_owner/:agentId/...
 *   x-knoqknoq-internal: INTERNAL_SECRET            (constant-time compare, fails closed when unset)
 *   x-knoqknoq-gate:     base64(JSON AgentGate)     (its agentId must equal :agentId)
 *
 * Same style as createApp: a portable Hono app over Ports, so every route runs in memory under test.
 * Response bodies are exactly the schemas in @knoqknoq/owner-contract.
 */
import { Hono, type Context } from "hono";
import { z } from "zod";
import { buildConciergePrompt, cleanPageText, relevantPassages, PAGE_LIMITS, type ProfilePage, compileRule, defaultGreeting, factCategory, publishedFacts, readBack, sharableFacts, sharablePages, wrapVisitorText, type ApprovalEvent, type ProfileFact } from "@knoqknoq/core";
import { currentPolicy, markKnowledgeChanged, publishPolicy, visitorKnowledge, type PolicyDoc, storedPages } from "./policy";
import { decideQuestion } from "./simulate";
import { preflight, recordTest, reviewFacts, testQuestions } from "./preflight";
import { DAILY_ANSWERS, resetsAt, usageToday } from "./usage";
import { probeProvider } from "./probe";
import { timingSafeEqual } from "./equal";
import { ActivityFilterSchema, ActionSettingsInputSchema, DocumentActionSchema, DocumentInputSchema, QuestionInputSchema, DecisionInputSchema, FactsInputSchema, FlagInputSchema, AuditFilterSchema, KnowledgeActionSchema, PagesInputSchema, KnowledgeInputSchema, PolicyInputSchema, SimulateInputSchema, type AuditFilter, ProfileActionSchema, ProfileInputSchema, ReplyInputSchema, RequestFilterSchema, RuleInputSchema, SeedInputSchema, SettingsSchemas, TakeoverInputSchema, isSettingsSection, type FactInput, type Profile, type SettingsMap, type SettingsSection } from "@knoqknoq/owner-contract";
import { actionSettings, addDocument, documents, dropQuestion, openQuestions, setDocument } from "./assistant";
import { toActivityItem, toAuditEvent, toFact, toIso, toRequestItem, toRule, contactSourceLabel, isProfileFact, validTimeZone, PROFILE_FACT_PREFIX } from "./owner-map";
import { hasCalendar } from "./ports";
import type { AgentGate, Contact, Ports, RequestRecord } from "./ports";
import { redeliver, decide, makeCtx, ownerReply, ownerThread, setTakeover, wipeSite, type Ctx } from "./service";

export const INTERNAL_HEADER = "x-knoqknoq-internal";
export const GATE_HEADER = "x-knoqknoq-gate";
export const OWNER_PREFIX = "/_owner/";

// ---------------------------------------------------------------------------
// Gate header

const GateSchema = z.object({
  agentId: z.string().min(1).max(120),
  slug: z.string().min(1).max(120),
  ownerName: z.string().max(200),
  role: z.string().max(200).optional(),
  photoUrl: z.string().max(1000).optional(),
  status: z.enum(["preview", "live", "paused"]),
  entitlementActive: z.boolean(),
  entitlementUntil: z.number().optional(),
  publicHost: z.string().max(253).optional(),
  providerKind: z.enum(["hosted", "hermes"]),
  providerHealthy: z.boolean(),
  accent: z.string().max(20),
  allowedOrigins: z.array(z.string().max(300)).max(50),
  hostnameVerified: z.boolean(),
  configRevision: z.number().int(),
  integrations: z.unknown().optional(),
});

/** Caller side: the exact value to send in x-knoqknoq-gate. */
export function encodeGateHeader(gate: AgentGate): string {
  const bytes = new TextEncoder().encode(JSON.stringify(gate));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function decodeGateHeader(raw: string | null | undefined): AgentGate | null {
  if (!raw || raw.length > 20_000) return null;
  try {
    const bin = atob(raw);
    const json = new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
    const parsed = GateSchema.safeParse(JSON.parse(json));
    return parsed.success ? (parsed.data as AgentGate) : null;
  } catch { return null; }
}

const jsonRes = (status: number, code: string, message: string, extra: object = {}) =>
  new Response(JSON.stringify({ code, message, error: { code, message }, ...extra }), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/**
 * Checks the secret and the gate header for a /_owner/:agentId/... request. Used by the Worker before it
 * routes to the Durable Object, and again inside createOwnerApi, so each layer is safe on its own.
 */
export function authorizeOwnerRequest(req: Request, secret: string | undefined, agentId: string): { ok: true; gate: AgentGate } | { ok: false; res: Response } {
  if (!secret) return { ok: false, res: jsonRes(503, "INTERNAL_NOT_CONFIGURED", "The owner service has no internal secret configured.") }; // fail closed
  const presented = req.headers.get(INTERNAL_HEADER);
  if (!presented) return { ok: false, res: jsonRes(401, "UNAUTHENTICATED", "Missing internal credential.") };
  if (!timingSafeEqual(presented, secret)) return { ok: false, res: jsonRes(403, "FORBIDDEN", "Not allowed.") };
  const gate = decodeGateHeader(req.headers.get(GATE_HEADER));
  if (!gate) return { ok: false, res: jsonRes(400, "BAD_GATE", "The agent snapshot header is missing or invalid.") };
  if (gate.agentId !== agentId) return { ok: false, res: jsonRes(400, "AGENT_MISMATCH", "The snapshot is for a different agent.") };
  return { ok: true, gate };
}

export const ownerPathAgentId = (pathname: string): string | null => {
  if (!pathname.startsWith(OWNER_PREFIX)) return null;
  const id = pathname.slice(OWNER_PREFIX.length).split("/")[0];
  if (!id) return null;
  try { return decodeURIComponent(id); } catch { return null; }
};

// ---------------------------------------------------------------------------
// Stored documents (OwnerData sections)

interface ProfileDoc { name?: string; role?: string; services?: string; pricing?: string; declines?: string; photoUrl?: string | null; manualFields: string[]; revision: number }
interface StagedChange { id: string; before: string; after: string; sourceUrl?: string }
interface EmbedDoc { layout: "bubble" | "inline"; position: "right" | "left"; open: boolean; greeting?: string; allowedOrigins: string[]; excludedPaths: string[]; matchSite?: boolean; revision: number }

const DEFAULT_FLAGS: Record<string, boolean> = { telegramPreview: false };
const MAX_IDEM = 200;
const MAX_RULES = 50;
const TEXT_FIELDS = ["name", "role", "responseTime", "services", "pricing", "declines"] as const;
const PF_LABEL = { services: "Services", pricing: "Pricing", declines: "Work I decline" } as const;

type Env = { Variables: { ctx: Ctx; gate: AgentGate } };

export function createOwnerApi(ports: Ports, opts: { internalSecret: string | undefined }) {
  const app = new Hono<Env>().basePath("/_owner/:agentId");

  const json = (c: Context<Env>, body: unknown, status = 200) => c.json(body as never, status as never);
  const err = (c: Context<Env>, status: number, code: string, message: string, extra: object = {}) =>
    json(c, { code, message, error: { code, message }, ...extra }, status);
  const noContent = (c: Context<Env>) => c.body(null, 204);

  async function input<S extends z.ZodTypeAny>(c: Context<Env>, schema: S): Promise<{ ok: true; data: z.infer<S> } | { ok: false; res: Response }> {
    const r = schema.safeParse(await c.req.json().catch(() => undefined));
    if (r.success) return { ok: true, data: r.data };
    const fields: Record<string, string> = {};
    for (const i of r.error.issues) fields[i.path.join(".") || "_"] ??= i.message;
    return { ok: false, res: err(c, 422, "INVALID_INPUT", r.error.issues[0]?.message ?? "Some details are not valid.", { fields }) };
  }

  app.use("*", async (c, next) => {
    const a = authorizeOwnerRequest(c.req.raw, opts.internalSecret, c.req.param("agentId"));
    if (!a.ok) return a.res;
    c.set("gate", a.gate);
    c.set("ctx", makeCtx(ports, a.gate)); // storage is keyed by the verified agent id: one agent never reaches another's data
    await next();
  });
  app.notFound((c) => err(c, 404, "NOT_FOUND", "No such route."));
  app.onError((e, c) => {
    return err(c, 500, "INTERNAL", "Something went wrong. Retry in a moment.", { retryable: true });
  });

  // ---- helpers ----
  const audit = (ctx: Ctx, action: string, detail?: string, rule?: string) =>
    ctx.owner.log({ actor: "owner", action, channel: "dashboard", result: "ok", detail, rule, at: ctx.ports.now() });

  async function seen(ctx: Ctx, scoped: string): Promise<boolean> {
    return ((await ctx.owner.section<{ keys: string[] }>("idem"))?.keys ?? []).includes(scoped);
  }
  async function remember(ctx: Ctx, scoped: string) {
    const keys = (await ctx.owner.section<{ keys: string[] }>("idem"))?.keys ?? [];
    await ctx.owner.setSection("idem", { keys: [...keys, scoped].slice(-MAX_IDEM) });
  }

  async function detailOf(ctx: Ctx, rec: RequestRecord, note?: string) {
    const [contact, thread, settings] = await Promise.all([ctx.owner.getContact(rec.contactId), ownerThread(ctx, rec), ctx.owner.settings()]);
    return {
      ...toRequestItem(rec, contact, { takeover: thread.takeover, deleted: thread.deleted }, settings.timezone),
      thread: thread.messages.map((m) => ({ id: m.id, role: m.role, text: m.text, at: toIso(m.at) })),
      ...(contact ? { contactSource: contactSourceLabel(contact), ...(contact.company ? { contactCompany: contact.company } : {}) } : {}),
      ...(note ? { note } : {}),
    };
  }

  // Account deletion: threads, requests, facts, devices and schedules.
  app.delete("/data", async (c) => {
    await wipeSite(c.get("ctx"));
    return json(c, { ok: true });
  });

  // =========================================================================
  // Requests
  app.get("/requests", async (c) => {
    const ctx = c.get("ctx");
    const q = z.object({
      filter: RequestFilterSchema.default("all"), q: z.string().max(200).optional(), cursor: z.string().max(20).optional(),
      limit: z.coerce.number().int().min(1).max(100).default(20),
    }).safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!q.success) return err(c, 422, "INVALID_INPUT", "Check the filter and try again.");
    const { filter, limit } = q.data;
    const all = (await ctx.owner.listRequests()).sort((a, b) => (b.decidedAt ?? b.createdAt) - (a.decidedAt ?? a.createdAt));
    let rows = all.filter((r) => (filter === "all" ? true : filter === "needs_you" ? r.status === "pending" : r.status === filter));
    const term = q.data.q?.trim().toLowerCase();
    const contacts = new Map<string, Contact | undefined>();
    const contactOf = async (r: RequestRecord) => { if (!contacts.has(r.contactId)) contacts.set(r.contactId, await ctx.owner.getContact(r.contactId)); return contacts.get(r.contactId); };
    if (term) {
      const keep: RequestRecord[] = [];
      for (const r of rows) { const ct = await contactOf(r); if (`${ct?.name ?? ""} ${ct?.company ?? ""} ${r.need}`.toLowerCase().includes(term)) keep.push(r); }
      rows = keep;
    }
    const start = Math.max(0, Number(q.data.cursor) || 0);
    const page = rows.slice(start, start + limit);
    const tz = (await ctx.owner.settings()).timezone;
    const items = [];
    for (const r of page) { const t = await ownerThread(ctx, r, false); items.push(toRequestItem(r, await contactOf(r), { takeover: t.takeover, deleted: t.deleted }, tz)); }
    return json(c, { items, nextCursor: start + limit < rows.length ? String(start + limit) : null, needsYouCount: all.filter((r) => r.status === "pending").length });
  });

  app.get("/requests/:id", async (c) => {
    const ctx = c.get("ctx");
    const rec = await ctx.owner.getRequest(c.req.param("id"));
    return rec ? json(c, await detailOf(ctx, rec)) : err(c, 404, "NOT_FOUND", "No such request.");
  });

  app.post("/requests/:id/decision", async (c) => {
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    const b = await input(c, DecisionInputSchema);
    if (!b.ok) return b.res;
    const rec = await ctx.owner.getRequest(id);
    if (!rec) return err(c, 404, "NOT_FOUND", "No such request.");
    const scoped = `decision:${id}:${b.data.idempotencyKey}`;
    if (await seen(ctx, scoped)) return json(c, await detailOf(ctx, rec)); // a replay returns the current state, never acts twice
    if (rec.revision !== b.data.revision) return err(c, 409, "STALE_REVISION", "This request changed. Reload to see the latest.");

    let ev: ApprovalEvent;
    if (b.data.decision === "approve") {
      const w = b.data.window;
      const t = w ? Date.parse(w) : NaN;
      const slot = Number.isNaN(t) ? rec.proposedSlots[0] : rec.proposedSlots.find((p) => Date.parse(p) === t) ?? new Date(t).toISOString();
      ev = { type: "approve", slot: slot ?? "" };
    } else if (b.data.decision === "suggest") {
      if (!hasCalendar(ports)) return err(c, 422, "NOT_AVAILABLE", "Suggesting another time is not available yet.");
      const text = (b.data.window ?? b.data.note ?? "").trim();
      if (!text) return err(c, 422, "WINDOW_REQUIRED", "Say when would work instead.");
      ev = { type: "suggest", text: text.slice(0, 500) };
    } else ev = { type: "decline" };

    const r = await decide(ctx, id, ev, b.data.revision);
    if (!r.ok) return err(c, r.code === "NOT_FOUND" ? 404 : 409, r.code, r.code === "ALREADY_DECIDED" ? "This request was already decided." : "This request changed. Reload to see the latest.");
    await remember(ctx, scoped);
    return json(c, await detailOf(ctx, r.request, r.note));
  });

  app.post("/requests/:id/redeliver", async (c) => {
    const ctx = c.get("ctx");
    const rec = await ctx.owner.getRequest(c.req.param("id"));
    if (!rec) return err(c, 404, "NOT_FOUND", "No such request.");
    const next = await redeliver(ctx, rec);
    if (!next) return err(c, 409, "NOTHING_TO_RETRY", "There is no failed email to send again.");
    await audit(ctx, "delivery_retried", rec.id);
    return json(c, await detailOf(ctx, next));
  });

  app.post("/requests/:id/takeover", async (c) => {
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    const b = await input(c, TakeoverInputSchema);
    if (!b.ok) return b.res;
    const rec = await ctx.owner.getRequest(id);
    if (!rec) return err(c, 404, "NOT_FOUND", "No such request.");
    if (rec.revision !== b.data.revision) return err(c, 409, "STALE_REVISION", "This request changed. Reload to see the latest.");
    if (rec.threadId.startsWith("api:")) return err(c, 409, "NO_THREAD", "This request came from a machine caller. There is no conversation to step into.");
    if (!(await setTakeover(ctx, id, b.data.action === "start"))) return err(c, 404, "NOT_FOUND", "No such request.");
    return json(c, await detailOf(ctx, rec));
  });

  app.post("/requests/:id/reply", async (c) => {
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    const b = await input(c, ReplyInputSchema);
    if (!b.ok) return b.res;
    const rec = await ctx.owner.getRequest(id);
    if (!rec) return err(c, 404, "NOT_FOUND", "No such request.");
    const scoped = `reply:${id}:${b.data.idempotencyKey}`;
    if (await seen(ctx, scoped)) return json(c, await detailOf(ctx, rec));
    if (rec.revision !== b.data.revision) return err(c, 409, "STALE_REVISION", "This request changed. Reload to see the latest.");
    if (!(await ownerReply(ctx, id, b.data.text))) return err(c, 409, "NOT_IN_TAKEOVER", "Step in before replying.");
    await remember(ctx, scoped);
    await audit(ctx, "owner_reply", id); // identifiers only, never the text
    return json(c, await detailOf(ctx, rec));
  });

  // =========================================================================
  // Rules
  app.get("/rules", async (c) => {
    const rules = await c.get("ctx").owner.rules();
    return json(c, { items: rules.map(toRule), usingDefaults: rules.length === 0 });
  });

  app.post("/rules", async (c) => {
    const ctx = c.get("ctx");
    const b = await input(c, RuleInputSchema);
    if (!b.ok) return b.res;
    const policy = compileRule(b.data.sentence);
    // The owner confirmed this exact read-back on screen. If our reading differs, do not save a rule they did not see.
    if (b.data.readBack !== undefined && b.data.readBack.trim() !== readBack(policy)) return err(c, 409, "READBACK_MISMATCH", "The rule is read differently now. Review it and confirm again.", { readBack: readBack(policy) });
    const rules = await ctx.owner.rules();
    const existing = b.data.id ? rules.find((r) => r.id === b.data.id) : undefined;
    if (b.data.id && !existing) return err(c, 404, "NOT_FOUND", "No such rule.");
    if (!existing && rules.length >= MAX_RULES) return err(c, 409, "TOO_MANY_RULES", "You have reached the limit of 50 rules. Remove one first.");
    const rule = { id: existing?.id ?? ctx.ports.id("rule"), policy, active: policy.kind !== "unenforceable" };
    await ctx.owner.setRules(existing ? rules.map((r) => (r.id === rule.id ? rule : r)) : [...rules, rule]);
    await audit(ctx, "rule_saved", rule.id);
    return json(c, toRule(rule));
  });

  app.delete("/rules/:id", async (c) => {
    const ctx = c.get("ctx");
    const rules = await ctx.owner.rules();
    if (!rules.some((r) => r.id === c.req.param("id"))) return err(c, 404, "NOT_FOUND", "No such rule.");
    await ctx.owner.setRules(rules.filter((r) => r.id !== c.req.param("id")));
    await audit(ctx, "rule_removed", c.req.param("id"));
    return noContent(c);
  });

  // =========================================================================
  // Profile, facts, seed
  const profileDoc = async (ctx: Ctx): Promise<ProfileDoc> => (await ctx.owner.section<ProfileDoc>("profile")) ?? { manualFields: [], revision: 1 };

  async function buildProfile(ctx: Ctx): Promise<Profile> {
    const [d, facts, persona, settings] = await Promise.all([profileDoc(ctx), ctx.owner.facts(), ctx.owner.persona(), ctx.owner.settings()]);
    return {
      name: d.name ?? ctx.gate.ownerName,
      role: d.role ?? ctx.gate.role ?? "",
      responseTime: settings.statusLine,
      services: d.services ?? "", pricing: d.pricing ?? "", declines: d.declines ?? "",
      photoUrl: d.photoUrl ?? ctx.gate.photoUrl ?? null,
      facts: publishedFacts(facts).filter((f) => !isProfileFact(f)).map(toFact),
      manualFields: d.manualFields,
      formality: persona.formality,
      revision: d.revision,
    };
  }
  const bumpProfile = async (ctx: Ctx, patch: Partial<ProfileDoc> = {}) => {
    const d = await profileDoc(ctx);
    await ctx.owner.setSection("profile", { ...d, ...patch, revision: d.revision + 1 });
  };

  /** The assistant answers only from facts, so the text fields become owner supplied facts it can read. */
  async function syncProfileFacts(ctx: Ctx, d: ProfileDoc) {
    const all = await ctx.owner.facts();
    const facts = all.filter((f) => !isProfileFact(f));
    for (const k of ["services", "pricing", "declines"] as const) {
      const v = (d[k] ?? "").trim();
      if (!v) continue;
      const id = `${PROFILE_FACT_PREFIX}${k}`, fact = `${PF_LABEL[k]}: ${v}`;
      const same = all.find((f) => f.id === id && f.fact === fact);
      facts.push(same ?? { id, fact, ownerSupplied: true, category: "expertise" });
    }
    await ctx.owner.setFacts(facts);
  }

  const newFact = (ctx: Ctx, i: FactInput): ProfileFact => ({ id: i.id ?? ctx.ports.id("f"), fact: i.text, ...(i.sourceUrl ? { sourceUrl: i.sourceUrl } : {}), ownerSupplied: !!i.ownerSupplied });

  /** Writes facts by mode. Owner supplied facts are never replaced by a crawl. Returns whether anything changed. */
  async function writeFacts(ctx: Ctx, mode: "replace" | "merge" | "stage", incoming: FactInput[]): Promise<{ changed: boolean; staged: number }> {
    const all = await ctx.owner.facts();
    const hidden = all.filter(isProfileFact);
    const cur = all.filter((f) => !isProfileFact(f));
    const owned = (id?: string) => !!id && cur.some((f) => f.id === id && f.ownerSupplied);
    // Only the owner brings a withdrawn fact back, on the knowledge screen.
    const withdrawn = (id?: string) => !!id && cur.some((f) => f.id === id && f.state === "withdrawn");
    let next = cur;
    let staged = (await ctx.owner.section<StagedChange[]>("rescan")) ?? [];
    const upsert = (list: ProfileFact[], f: ProfileFact) => (list.some((x) => x.id === f.id) ? list.map((x) => (x.id === f.id ? f : x)) : [...list, f]);

    if (mode === "replace") {
      // A withdrawn fact stays as a record, so the next crawl cannot quietly publish it again.
      const kept = cur.filter((f) => f.ownerSupplied || f.state === "withdrawn");
      const gone = new Set(kept.filter((f) => f.state === "withdrawn").map((f) => f.fact.trim().toLowerCase()));
      const fresh = incoming.filter((i) => (i.ownerSupplied || !owned(i.id)) && !gone.has(i.text.trim().toLowerCase()) && !withdrawn(i.id)).map((i) => newFact(ctx, i));
      next = fresh.reduce(upsert, kept);
      staged = [];
    } else if (mode === "merge") {
      for (const i of incoming) {
        if ((owned(i.id) && !i.ownerSupplied) || withdrawn(i.id) || next.some((f) => f.state === "withdrawn" && f.fact.trim().toLowerCase() === i.text.trim().toLowerCase())) continue;
        const dup = !i.id && next.find((f) => f.fact.trim().toLowerCase() === i.text.trim().toLowerCase());
        if (dup) continue;
        const before = i.id ? next.find((f) => f.id === i.id) : undefined;
        next = upsert(next, { ...newFact(ctx, i), ...(before?.state ? { state: before.state } : {}), ...(before?.category ? { category: before.category } : {}) });
      }
    } else {
      for (const i of incoming) {
        if (withdrawn(i.id)) continue;
        if (i.ownerSupplied) { next = upsert(next, newFact(ctx, i)); continue; }
        const existing = i.id ? cur.find((f) => f.id === i.id) : undefined;
        if (cur.some((f) => f.state === "withdrawn" && f.fact.trim().toLowerCase() === i.text.trim().toLowerCase())) continue;
        if (owned(i.id)) continue; // a manual edit is never overwritten silently
        if (existing && existing.fact === i.text) continue;
        if (!existing && cur.some((f) => f.fact.trim().toLowerCase() === i.text.trim().toLowerCase())) continue;
        const ch: StagedChange = { id: existing?.id ?? i.id ?? ctx.ports.id("f"), before: existing?.fact ?? "", after: i.text, ...(i.sourceUrl ? { sourceUrl: i.sourceUrl } : {}) };
        staged = staged.some((s) => s.id === ch.id) ? staged.map((s) => (s.id === ch.id ? ch : s)) : [...staged, ch];
      }
    }
    const changed = JSON.stringify(next) !== JSON.stringify(cur);
    if (changed) await ctx.owner.setFacts([...next, ...hidden]);
    await ctx.owner.setSection("rescan", staged);
    return { changed, staged: staged.length };
  }

  // =========================================================================
  // Knowledge and permissions
  const toKnowledge = (f: ProfileFact) => ({
    id: f.id, text: f.fact, sourceUrl: f.sourceUrl ?? null, ownerSupplied: !!f.ownerSupplied,
    category: factCategory(f), state: f.state ?? ("published" as const),
  });
  const knowledge = async (ctx: Ctx) => ({ items: (await ctx.owner.facts()).map(toKnowledge), pages: await storedPages(ctx.owner) });

  /** A fresh read of the website. A page keeps its approval only while its text is exactly what was approved. */
  async function writePages(ctx: Ctx, read: { url: string; title: string; text: string }[]): Promise<void> {
    const before = await storedPages(ctx.owner);
    const next: ProfilePage[] = [];
    for (const r of read.slice(0, PAGE_LIMITS.maxPages)) {
      const text = cleanPageText(r.text);
      if (!text || next.some((p) => p.url === r.url)) continue;
      const same = before.find((p) => p.url === r.url && p.text === text);
      next.push({ id: same?.id ?? ctx.ports.id("pg"), url: r.url, title: cleanPageText(r.title).slice(0, 160), text, state: same?.state ?? "pending" });
    }
    const dropped = before.some((p) => p.state === "published" && !next.some((n) => n.id === p.id));
    if (dropped) await markKnowledgeChanged(ctx.owner, ctx.ports.now());
    await ctx.owner.setSection("pages", next);
  }
  const toPolicy = (p: PolicyDoc) => ({ ...p, publishedAt: p.publishedAt === null ? null : toIso(p.publishedAt) });

  app.get("/knowledge", async (c) => json(c, await knowledge(c.get("ctx"))));

  app.post("/knowledge", async (c) => {
    const ctx = c.get("ctx");
    const b = await input(c, KnowledgeInputSchema);
    if (!b.ok) return b.res;
    const facts = await ctx.owner.facts();
    if (facts.length >= 200) return err(c, 409, "TOO_MANY_FACTS", "You have reached the limit of 200 facts.");
    const fact: ProfileFact = { id: ctx.ports.id("f"), fact: b.data.text, category: b.data.category, ownerSupplied: true };
    await ctx.owner.setFacts([...facts, fact]);
    await bumpProfile(ctx);
    await audit(ctx, "fact_published", fact.id);
    return json(c, await knowledge(ctx));
  });

  app.post("/knowledge/:id", async (c) => {
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    const b = await input(c, KnowledgeActionSchema);
    if (!b.ok) return b.res;
    const facts = await ctx.owner.facts();
    if (!facts.some((f) => f.id === id)) return err(c, 404, "NOT_FOUND", "No such fact.");
    const withdraw = b.data.action === "withdraw";
    // Mark the change first: if the write below fails, the assistant has only forgotten old replies.
    if (withdraw) await markKnowledgeChanged(ctx.owner, ctx.ports.now());
    await ctx.owner.setFacts(facts.map((f) => (f.id === id ? { ...f, state: withdraw ? ("withdrawn" as const) : ("published" as const) } : f)));
    await bumpProfile(ctx);
    await audit(ctx, withdraw ? "fact_withdrawn" : "fact_published", id);
    return json(c, await knowledge(ctx));
  });

  app.put("/knowledge/pages", async (c) => {
    const ctx = c.get("ctx");
    const b = await input(c, PagesInputSchema);
    if (!b.ok) return b.res;
    await writePages(ctx, b.data.pages);
    await audit(ctx, "pages_read", String(b.data.pages.length));
    return json(c, await knowledge(ctx));
  });

  app.post("/knowledge/pages/:id", async (c) => {
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    const b = await input(c, KnowledgeActionSchema);
    if (!b.ok) return b.res;
    const pages = await storedPages(ctx.owner);
    if (!pages.some((p) => p.id === id)) return err(c, 404, "NOT_FOUND", "No such page.");
    const withdraw = b.data.action === "withdraw";
    if (withdraw) await markKnowledgeChanged(ctx.owner, ctx.ports.now());
    await ctx.owner.setSection("pages", pages.map((p) => (p.id === id ? { ...p, state: withdraw ? ("withdrawn" as const) : ("published" as const) } : p)));
    await audit(ctx, withdraw ? "page_withdrawn" : "page_published", id);
    return json(c, await knowledge(ctx));
  });

  app.get("/policy", async (c) => json(c, toPolicy(await currentPolicy(c.get("ctx").owner))));

  app.put("/policy", async (c) => {
    const ctx = c.get("ctx");
    const b = await input(c, PolicyInputSchema);
    if (!b.ok) return b.res;
    const next = await publishPolicy(ctx.owner, b.data.revision, b.data.capabilities, ctx.ports.now());
    if (!next) return err(c, 409, "STALE_REVISION", "Permissions changed elsewhere. Reload, then apply your changes again.");
    await audit(ctx, "policy_published", `v${next.revision}`);
    return json(c, toPolicy(next));
  });

  // A dry run: the real provider and the published policy, with no thread, request or notification.
  async function dryRun(ctx: Ctx, gate: AgentGate, q: z.infer<typeof SimulateInputSchema>) {
    const [{ all, policy }, stored, rules, persona] = await Promise.all([visitorKnowledge(ctx.owner), storedPages(ctx.owner), ctx.owner.rules(), ctx.owner.persona()]);
    const caps = q.capabilities ?? policy.capabilities;
    const passages = relevantPassages(sharablePages(stored, caps), q.message);
    const system = buildConciergePrompt({ ownerName: gate.ownerName, ...persona }, sharableFacts(all, caps), rules.filter((r) => r.active).map((r) => readBack(r.policy)), { capabilities: caps, passages });
    const question = q.caller === "ai" ? `[An AI agent is asking for someone else]\n${q.message}` : q.message;
    const out = await probeProvider(ports, gate, system, wrapVisitorText(question));
    const byFacts = decideQuestion(q.message, all, caps);
    // The page excerpts the model was given are listed with the facts. With no matching fact, they are the answer's source.
    const used = passages.map((p, i) => ({ id: `${p.pageId}-${i}`, text: p.text }));
    const decided = byFacts.decision === "no_fact" && used.length
      ? { decision: "allowed" as const, reason: "Website pages you approved match this question.", sources: used }
      : byFacts.decision === "allowed" ? { ...byFacts, sources: [...byFacts.sources, ...used] } : byFacts;
    return { out, body: { provider: gate.providerKind, ...decided, policyRevision: policy.revision, draft: !!q.capabilities } };
  }
  const providerDown = (c: Context<Env>, out: { code: string; message: string; retryable: boolean }) =>
    err(c, out.code === "AUTH_REJECTED" ? 502 : 503, "PROVIDER_UNAVAILABLE", out.message, { retryable: out.retryable });

  app.post("/simulate", async (c) => {
    const b = await input(c, SimulateInputSchema);
    if (!b.ok) return b.res;
    const ctx = c.get("ctx"), gate = c.get("gate");
    const { out, body } = await dryRun(ctx, gate, b.data);
    if (!out.ok) return providerDown(c, out);
    if (!b.data.capabilities) await recordTest(ctx.owner, gate.providerKind, body.decision);
    return json(c, { reply: out.reply, ...body });
  });

  // The visitor questions publishing asks for, all at once. The owner reads the answers on screen.
  app.post("/preflight/tests", async (c) => {
    const ctx = c.get("ctx"), gate = c.get("gate");
    const runs = await Promise.all((await testQuestions(ctx.owner)).map(async (t) => ({ ...t, ...(await dryRun(ctx, gate, { message: t.question, caller: "human" })) })));
    const results = [];
    for (const r of runs) { // recorded one by one: each write reads the last
      if (!r.out.ok) return providerDown(c, r.out);
      await recordTest(ctx.owner, gate.providerKind, r.body.decision);
      results.push({ kind: r.kind, question: r.question, reply: r.out.reply });
    }
    return json(c, { results, checks: await preflight(ctx.owner, gate.providerKind) });
  });

  app.get("/preflight", async (c) => json(c, await preflight(c.get("ctx").owner, (c.get("gate")).providerKind)));

  app.post("/preflight/knowledge", async (c) => {
    const ctx = c.get("ctx");
    await reviewFacts(ctx.owner);
    await audit(ctx, "knowledge_reviewed", "facts");
    return json(c, await preflight(ctx.owner, (c.get("gate")).providerKind));
  });

  app.get("/profile", async (c) => json(c, await buildProfile(c.get("ctx"))));

  app.put("/profile", async (c) => {
    const ctx = c.get("ctx");
    const b = await input(c, ProfileInputSchema);
    if (!b.ok) return b.res;
    const cur = await buildProfile(ctx);
    if (b.data.revision !== cur.revision) return err(c, 409, "STALE_REVISION", "The profile changed elsewhere. Reload to see it.");
    const manual = new Set(cur.manualFields);
    for (const k of TEXT_FIELDS) if (b.data[k] !== cur[k]) manual.add(k);
    const d: ProfileDoc = { ...(await profileDoc(ctx)), name: b.data.name, role: b.data.role, services: b.data.services, pricing: b.data.pricing, declines: b.data.declines, manualFields: [...manual] };
    await ctx.owner.setSection("profile", { ...d, revision: d.revision + 1 });
    await ctx.owner.setSettings({ statusLine: b.data.responseTime });
    if (b.data.formality !== undefined) await ctx.owner.setPersona({ formality: b.data.formality as 0 | 1 | 2 });
    await syncProfileFacts(ctx, d);
    await audit(ctx, "profile_saved");
    return json(c, await buildProfile(ctx));
  });

  app.post("/profile", async (c) => {
    const ctx = c.get("ctx");
    const b = await input(c, ProfileActionSchema);
    if (!b.ok) return b.res;
    const staged = (await ctx.owner.section<StagedChange[]>("rescan")) ?? [];
    if (b.data.action === "rescan") {
      // The crawl itself runs in the web app and stages what it found (PUT /facts, mode "stage"). This returns the staged changes.
      return json(c, { changed: staged.map((s) => ({ id: s.id, before: s.before, after: s.after, ...(s.sourceUrl ? { sourceUrl: s.sourceUrl } : {}) })) });
    }
    const ids = new Set(b.data.ids);
    const facts = await ctx.owner.facts();
    let next = facts;
    let applied = 0;
    for (const s of staged.filter((x) => ids.has(x.id))) {
      const existing = next.find((f) => f.id === s.id);
      if (existing?.ownerSupplied || existing?.state === "withdrawn") continue; // dropped below: the owner's own choice wins
      const f: ProfileFact = { id: s.id, fact: s.after, ...(s.sourceUrl ? { sourceUrl: s.sourceUrl } : {}), ownerSupplied: false, ...(existing?.category ? { category: existing.category } : {}) };
      next = existing ? next.map((x) => (x.id === s.id ? f : x)) : [...next, f];
      applied++;
    }
    await ctx.owner.setFacts(next);
    await ctx.owner.setSection("rescan", staged.filter((s) => !ids.has(s.id)));
    if (applied) { await bumpProfile(ctx); await audit(ctx, "rescan_applied"); }
    return json(c, await buildProfile(ctx));
  });

  app.put("/facts", async (c) => {
    const ctx = c.get("ctx");
    const b = await input(c, FactsInputSchema);
    if (!b.ok) return b.res;
    const r = await writeFacts(ctx, b.data.mode, b.data.facts);
    if (r.changed) await bumpProfile(ctx);
    await audit(ctx, "facts_updated", b.data.mode);
    const p = await buildProfile(ctx);
    return json(c, { facts: p.facts, staged: r.staged, revision: p.revision });
  });

  app.post("/seed", async (c) => {
    const ctx = c.get("ctx");
    const b = await input(c, SeedInputSchema);
    if (!b.ok) return b.res;
    const done = await ctx.owner.section<{ at: number }>("seeded");
    if (done) return json(c, { seeded: false, facts: (await ctx.owner.facts()).filter((f) => !isProfileFact(f)).length }); // idempotent: the first seed wins
    await writeFacts(ctx, "merge", b.data.facts);
    if (b.data.pages.length) await writePages(ctx, b.data.pages);
    const p = b.data.profile;
    if (p) {
      const d: ProfileDoc = { ...(await profileDoc(ctx)), ...(p.name ? { name: p.name } : {}), ...(p.role !== undefined ? { role: p.role } : {}), ...(p.services !== undefined ? { services: p.services } : {}), ...(p.pricing !== undefined ? { pricing: p.pricing } : {}), ...(p.declines !== undefined ? { declines: p.declines } : {}), ...(p.photoUrl !== undefined ? { photoUrl: p.photoUrl } : {}) };
      await ctx.owner.setSection("profile", d);
      if (p.responseTime) await ctx.owner.setSettings({ statusLine: p.responseTime });
      if (p.formality !== undefined) await ctx.owner.setPersona({ formality: p.formality as 0 | 1 | 2 });
      await syncProfileFacts(ctx, d);
    }
    await ctx.owner.setSection("seeded", { at: ctx.ports.now() });
    await audit(ctx, "seeded");
    return json(c, { seeded: true, facts: (await ctx.owner.facts()).filter((f) => !isProfileFact(f)).length });
  });

  // =========================================================================
  // Settings
  async function readSection<K extends SettingsSection>(ctx: Ctx, section: K): Promise<SettingsMap[K]> {
    const gate = ctx.gate;
    const s = await ctx.owner.settings();
    const out: SettingsMap[SettingsSection] = await (async () => {
      switch (section) {
        case "connections": {
          const cal = gate.integrations?.calendar;
          const notifyChannel = gate.integrations?.telegramChatId ? ("telegram" as const) : gate.integrations?.ownerEmail ? ("email" as const) : null;
          return {
            calendar: { provider: cal ? (cal.kind === "google" ? ("google_calendar" as const) : ("calcom" as const)) : null, connected: !!cal, ...(cal ? { identity: cal.kind === "google" ? "Google Calendar" : cal.eventLink } : {}), timeZone: s.timezone },
            notify: { channel: notifyChannel, verified: notifyChannel !== null, ...(notifyChannel === "email" ? { identity: gate.integrations?.ownerEmail } : notifyChannel === "telegram" ? { identity: "Telegram" } : {}) },
            autoBook: s.autoBook,
          };
        }
        case "followups": return { ownerReminder4h: s.followUps.ownerReminder, visitorUpdate24h: s.followUps.visitorUpdate, slotNudge2d: s.followUps.slotNudge, confirm24h: s.followUps.callConfirmation };
        case "appearance": {
          const [stored, persona] = await Promise.all([ctx.owner.section<{ accent?: string }>("appearance"), ctx.owner.persona()]);
          return { accent: stored?.accent ?? gate.accent, greeting: persona.greeting ?? defaultGreeting({ ownerName: gate.ownerName, ...persona }) };
        }
        case "privacy": return { retentionDays: s.retentionDays, paused: (await ctx.owner.section<{ paused?: boolean }>("privacy"))?.paused ?? false };
        case "access": return { ...s.access, endpoint: `https://${gate.publicHost ?? gate.slug}` };
        case "embed": {
          const e = await ctx.owner.section<EmbedDoc>("embed");
          return { layout: e?.layout ?? "bubble", position: e?.position ?? "right", open: e?.open ?? false, ...(e?.greeting ? { greeting: e.greeting } : {}), allowedOrigins: e?.allowedOrigins ?? gate.allowedOrigins, excludedPaths: e?.excludedPaths ?? [], matchSite: e?.matchSite ?? true, revision: e?.revision ?? 0 };
        }
      }
    })();
    return out as SettingsMap[K];
  }

  app.get("/settings/:section", async (c) => {
    const section = c.req.param("section");
    if (!isSettingsSection(section)) return err(c, 404, "NOT_FOUND", "No such settings section.");
    return json(c, await readSection(c.get("ctx"), section));
  });

  app.put("/settings/:section", async (c) => {
    const ctx = c.get("ctx");
    const section = c.req.param("section");
    if (!isSettingsSection(section)) return err(c, 404, "NOT_FOUND", "No such settings section.");
    const b = await input(c, SettingsSchemas[section]);
    if (!b.ok) return b.res;
    const v = b.data as never;

    if (section === "connections") {
      const x = v as SettingsMap["connections"];
      const cur = await readSection(ctx, "connections");
      if (x.calendar.timeZone !== undefined && !validTimeZone(x.calendar.timeZone)) return err(c, 422, "INVALID_INPUT", "That time zone is not recognised.", { fields: { "calendar.timeZone": "Use a name like Europe/London." } });
      if (x.autoBook && (!cur.notify.verified || !cur.calendar.connected || (await ctx.owner.rules()).every((r) => !r.active))) return err(c, 409, "AUTO_BOOK_PREREQUISITES", "Auto-book needs a verified contact, a connected calendar and at least one enforceable rule.");
      // Calendar and contact channel are connected through the integrations flow, not here.
      await ctx.owner.setSettings({ autoBook: x.autoBook, ...(x.calendar.timeZone ? { timezone: x.calendar.timeZone } : {}) });
    } else if (section === "followups") {
      const x = v as SettingsMap["followups"];
      await ctx.owner.setSettings({ followUps: { ownerReminder: x.ownerReminder4h, visitorUpdate: x.visitorUpdate24h, slotNudge: x.slotNudge2d, callConfirmation: x.confirm24h } });
    } else if (section === "appearance") {
      const x = v as SettingsMap["appearance"];
      await ctx.owner.setSection("appearance", { accent: x.accent });
      await ctx.owner.setPersona({ greeting: x.greeting });
    } else if (section === "privacy") {
      const x = v as SettingsMap["privacy"];
      await ctx.owner.setSettings({ retentionDays: x.retentionDays });
      await ctx.owner.setSection("privacy", { paused: x.paused });
    } else if (section === "access") {
      const x = v as SettingsMap["access"];
      await ctx.owner.setSettings({ access: { mcp: x.mcp, a2a: x.a2a, rest: x.rest } }); // each door is opt-in; the endpoint is derived
    } else {
      const x = v as SettingsMap["embed"];
      const cur = await readSection(ctx, "embed");
      if (x.revision !== cur.revision) return err(c, 409, "STALE_REVISION", "Embed settings changed elsewhere. Reload to see them.");
      const doc: EmbedDoc = { layout: x.layout, position: x.position, open: x.open, ...(x.greeting ? { greeting: x.greeting } : {}), allowedOrigins: x.allowedOrigins, excludedPaths: x.excludedPaths, matchSite: x.matchSite ?? true, revision: x.revision + 1 };
      await ctx.owner.setSection("embed", doc);
    }
    await audit(ctx, `settings_${section}`);
    return json(c, await readSection(ctx, section));
  });

  // =========================================================================
  // Questions to teach, documents and extra chat actions
  const assistant = async (ctx: Ctx) => ({ questions: await openQuestions(ctx.owner), documents: await documents(ctx.owner), actions: await actionSettings(ctx.owner) });
  app.get("/assistant", async (c) => json(c, await assistant(c.get("ctx"))));

  app.post("/assistant/questions/:id", async (c) => {
    const ctx = c.get("ctx");
    const b = await input(c, QuestionInputSchema);
    if (!b.ok) return b.res;
    const q = (await openQuestions(ctx.owner)).find((x) => x.id === c.req.param("id"));
    if (!q) return err(c, 404, "NOT_FOUND", "That question is no longer waiting.");
    if (b.data.answer) {
      // The answer becomes an ordinary owner fact, so it can be seen and withdrawn like any other.
      await ctx.owner.setFacts([...(await ctx.owner.facts()), { id: ctx.ports.id("f"), fact: `${q.question} ${b.data.answer}`, ownerSupplied: true, category: "expertise" }]);
    }
    await dropQuestion(ctx.owner, q.id);
    await audit(ctx, b.data.answer ? "question_answered" : "question_dismissed", q.id);
    return json(c, await assistant(ctx));
  });

  app.put("/assistant/actions", async (c) => {
    const ctx = c.get("ctx");
    const b = await input(c, ActionSettingsInputSchema);
    if (!b.ok) return b.res;
    const links = b.data.links.map((l) => ({ id: l.id ?? ctx.ports.id("ln"), label: l.label, url: l.url }));
    await ctx.owner.setSection("actions", { ...b.data, links });
    await markKnowledgeChanged(ctx.owner, ctx.ports.now()); // a removed link stops at once
    await audit(ctx, "actions_saved");
    return json(c, await assistant(ctx));
  });

  app.post("/assistant/documents", async (c) => {
    const ctx = c.get("ctx");
    const b = await input(c, DocumentInputSchema);
    if (!b.ok) return b.res;
    const out = await addDocument(ctx.owner, ctx.ports.id("doc"), b.data.name, b.data.text);
    if (out === "empty") return err(c, 422, "EMPTY_DOCUMENT", "No readable text was found in that file.");
    if (out === "full") return err(c, 409, "TOO_MANY_DOCUMENTS", "You can keep 10 documents. Delete one first.");
    await markKnowledgeChanged(ctx.owner, ctx.ports.now());
    await audit(ctx, "document_added");
    return json(c, await assistant(ctx));
  });

  app.post("/assistant/documents/:id", async (c) => {
    const ctx = c.get("ctx");
    const b = await input(c, DocumentActionSchema);
    if (!b.ok) return b.res;
    if (!(await setDocument(ctx.owner, c.req.param("id"), b.data.action))) return err(c, 404, "NOT_FOUND", "No such document.");
    await markKnowledgeChanged(ctx.owner, ctx.ports.now());
    await audit(ctx, `document_${b.data.action}`, c.req.param("id"));
    return json(c, await assistant(ctx));
  });

  // =========================================================================
  // Flags
  const readFlags = async (ctx: Ctx) => ({ ...DEFAULT_FLAGS, ...((await ctx.owner.section<Record<string, boolean>>("flags")) ?? {}) });
  app.get("/flags", async (c) => json(c, { items: Object.entries(await readFlags(c.get("ctx"))).map(([flag, enabled]) => ({ flag, enabled })) }));
  app.put("/flags", async (c) => {
    const ctx = c.get("ctx");
    const b = await input(c, FlagInputSchema);
    if (!b.ok) return b.res;
    const flags = await readFlags(ctx);
    if (!(b.data.flag in flags) && Object.keys(flags).length >= 64) return err(c, 409, "TOO_MANY_FLAGS", "Too many preview options.");
    await ctx.owner.setSection("flags", { ...flags, [b.data.flag]: b.data.enabled });
    await audit(ctx, "flag_set", b.data.flag);
    return json(c, { flag: b.data.flag, enabled: b.data.enabled });
  });

  // =========================================================================
  // Activity
  app.get("/activity", async (c) => {
    const ctx = c.get("ctx");
    const sp = Object.fromEntries(new URL(c.req.url).searchParams);
    const f = ActivityFilterSchema.safeParse({ ...sp, ...(sp.limit !== undefined ? { limit: Number(sp.limit) } : {}) });
    if (!f.success) return err(c, 422, "INVALID_INPUT", "Check the filter and try again.");
    const days = { "24h": 1, "7d": 7, "30d": 30 } as const;
    const cutoff = f.data.range && f.data.range !== "all" ? ctx.ports.now() - days[f.data.range] * 86_400_000 : 0;
    const items = (await ctx.owner.activity()).filter((e) => e.at >= cutoff).map(toActivityItem)
      .filter((a) => (!f.data.channel || a.channel === f.data.channel) && (!f.data.outcome || a.outcome === f.data.outcome))
      .slice(0, f.data.limit ?? 50);
    return json(c, { items, nextCursor: null });
  });
  app.delete("/activity", async (c) => {
    const ctx = c.get("ctx");
    await ctx.owner.clearActivity();
    await audit(ctx, "activity_cleared"); // the log never claims it was empty
    return noContent(c);
  });

  // =========================================================================
  // Audit ledger. Read and export only: nothing here can change or remove an event.
  const PAGE = 50, EXPORT_MAX = 1000;
  const auditEvents = async (ctx: Ctx, f: AuditFilter) => {
    const days = { "24h": 1, "7d": 7, "30d": 30 } as const;
    const now = ctx.ports.now();
    const cutoff = f.range && f.range !== "all" ? now - days[f.range] * 86_400_000 : 0;
    return (await ctx.owner.audit(now)).filter((e) => e.at >= cutoff).map(toAuditEvent)
      .filter((a) => (!f.actor || a.actor === f.actor) && (!f.channel || a.channel === f.channel) && (!f.decision || a.decision === f.decision) && (!f.outcome || a.outcome === f.outcome));
  };

  app.get("/audit", async (c) => {
    const f = AuditFilterSchema.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!f.success) return err(c, 422, "INVALID_INPUT", "Check the filter and try again.");
    const all = await auditEvents(c.get("ctx"), f.data);
    // Ids start with a fixed-width time, so "older than the cursor" is a string comparison.
    const rest = f.data.cursor ? all.filter((e) => e.id < f.data.cursor!) : all;
    const items = rest.slice(0, PAGE);
    return json(c, { items, nextCursor: rest.length > PAGE ? items[items.length - 1]!.id : null });
  });

  app.post("/audit/exports", async (c) => {
    const b = await input(c, AuditFilterSchema);
    if (!b.ok) return b.res;
    const ctx = c.get("ctx");
    const items = (await auditEvents(ctx, b.data)).slice(0, EXPORT_MAX);
    await audit(ctx, "audit_exported");
    return json(c, { items, exportedAt: toIso(ctx.ports.now()) });
  });

  app.get("/security", async (c) => {
    const ctx = c.get("ctx"), now = ctx.ports.now();
    const [facts, policy, usage, events] = await Promise.all([ctx.owner.facts(), currentPolicy(ctx.owner), usageToday(ctx.owner, now), auditEvents(ctx, { range: "24h" })]);
    return json(c, {
      checkedAt: toIso(now), auditIntact: await ctx.owner.auditIntact(), publicFacts: sharableFacts(facts, policy.capabilities).length, policyRevision: policy.revision,
      usage: { answers: usage.answers, limit: DAILY_ANSWERS, resetsAt: toIso(resetsAt(now)) },
      last24h: { blocked: events.filter((e) => e.decision === "blocked").length, failed: events.filter((e) => e.outcome === "failed").length },
    });
  });

  return app;
}
