import { FakeProvider, type ChatProvider } from "@knoqknoq/gateway";
import { newToken, type Interval, compileRule } from "@knoqknoq/core";
import { createApp } from "./app";
import { createOwnerApi, encodeGateHeader } from "./owner-api";
import { KvOwnerData, KvThreadStore, MemoryKV } from "./stores";
import type { AgentGate, Calendar, Notifier, Ports, RequestRecord, Contact } from "./ports";

export const HOST = "maya.example.com";
export const INTERNAL_SECRET = "test-internal-secret";
export const NOW = Date.parse("2026-12-21T08:00:00Z"); // a Monday

export const baseGate = (over: Partial<AgentGate> = {}): AgentGate => ({
  agentId: "agent_1", slug: "maya", publicHost: "maya.example.com", ownerName: "Maya Lin", role: "Designer", status: "live", entitlementActive: true,
  providerKind: "hosted", providerHealthy: true, accent: "#5855CA", allowedOrigins: ["https://maya.example.com"], hostnameVerified: true, configRevision: 1, ...over,
});

export class FakeCalendar implements Calendar {
  isConnected = true; busy: Interval[] = []; events: { requestId: string; slot: string }[] = []; failNext: "slot_taken" | "error" | null = null;
  async connected() { return this.isConnected; }
  async freeBusy() { return this.busy; }
  cancelled: string[] = []; failCancel = false;
  async cancelEvent(eventId: string) { if (this.failCancel) return false; this.cancelled.push(eventId); return true; }
  async createEvent(a: { requestId: string; slot: string }) {
    if (this.failNext) { const reason = this.failNext; this.failNext = null; return { ok: false as const, reason }; }
    const dup = this.events.find((e) => e.requestId === a.requestId && e.slot === a.slot);
    if (!dup) this.events.push({ requestId: a.requestId, slot: a.slot });
    return { ok: true as const, eventId: `ev_${a.requestId}`, meetLink: "https://meet.google.com/abc-defg-hij" };
  }
}

export class FakeNotifier implements Notifier {
  owner: { request: RequestRecord; contact: Contact; actions: any; kind: string }[] = [];
  visitor: { to: string; kind: string }[] = []; ownerOk = true;
  async notifyOwner(a: any) { this.owner.push(a); return this.ownerOk; }
  booked: any[] = [];
  async confirmOwner(a: any) { this.booked.push(a); return true; }
  notes: string[] = [];
  async tellOwner(text: string) { this.notes.push(text); return true; }
  async emailVisitor(a: any) { this.visitor.push({ to: a.to, kind: a.kind }); return true; }
}

export function makeWorld(opts: { gate?: Partial<AgentGate>; provider?: ChatProvider; authed?: boolean; caller?: string | null; p1?: boolean; calendarOn?: boolean } = {}) {
  const gate = baseGate(opts.gate);
  const ownerKv = new MemoryKV();
  const threadKvs = new Map<string, MemoryKV>();
  const owner = new KvOwnerData(ownerKv);
  const calendar = new FakeCalendar();
  const notifier = new FakeNotifier();
  let n = 0; let clock = NOW; const rl = new Map<string, number>();
  const state = { gate, authed: opts.authed ?? true, caller: opts.caller === undefined ? "caller_1" : opts.caller, bot: true };

  const provider = opts.provider ?? new FakeProvider();
  const ports: Ports = {
    resolveHost: async (h) => (h === HOST ? state.gate : undefined),
    owner: () => owner,
    threads: () => (id) => { if (!threadKvs.has(id)) threadKvs.set(id, new MemoryKV()); return new KvThreadStore(threadKvs.get(id)!); },
    provider: () => provider,
    calendar: () => calendar,
    notifier: () => notifier,
    rateLimit: async (k, limit) => { const c = (rl.get(k) ?? 0) + 1; rl.set(k, c); return c <= limit; },
    secrets: { threadKek: newToken(32), actionSigningKey: "test-signing-key" },
    now: () => clock,
    id: (p) => `${p}_${++n}`,
    ownerAuth: async () => (state.authed ? { ownerId: "o1", agentId: gate.agentId } : null),
    callerAuth: async () => (state.caller ? { id: state.caller } : null),
    botCheck: async () => state.bot,
    p1: opts.p1 ?? true,
    calendarOn: opts.calendarOn,
  };
  const app = createApp(ports);
  const call = (path: string, init: RequestInit & { json?: unknown; origin?: string; device?: string } = {}) =>
    app.request(`https://${HOST}${path}`, {
      ...init,
      headers: { host: HOST, ...(init.json ? { "content-type": "application/json" } : {}), ...(init.origin ? { origin: init.origin } : {}), ...(init.device ? { "x-device-token": init.device } : {}), ...(init.headers as any) },
      body: init.json ? JSON.stringify(init.json) : init.body,
    });
  const ownerApi = createOwnerApi(ports, { internalSecret: INTERNAL_SECRET });
  /** Calls the internal owner API as the web app would. `secret: null` omits the header; `gate: null` omits the snapshot. */
  const ownerCall = (path: string, init: RequestInit & { json?: unknown; agentId?: string; secret?: string | null; gate?: AgentGate | string | null } = {}) => {
    const g = init.gate === undefined ? state.gate : init.gate;
    const headers: Record<string, string> = { ...(init.json !== undefined ? { "content-type": "application/json" } : {}), ...(init.headers as any) };
    if (init.secret !== null) headers["x-knoqknoq-internal"] = init.secret ?? INTERNAL_SECRET;
    if (g !== null) headers["x-knoqknoq-gate"] = typeof g === "string" ? g : encodeGateHeader(g);
    return ownerApi.request(`https://internal.example.test/_owner/${init.agentId ?? gate.agentId}${path}`, { ...init, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
  };
  return { app, call, ownerApi, ownerCall, owner, calendar, notifier, provider, ports, state, tick: (ms: number) => (clock += ms), now: () => clock, threadKvs, ownerKv };
}

export async function seed(w: ReturnType<typeof makeWorld>, rules: string[] = ["Never Fridays", "No calls under $2k budget"]) {
  await w.owner.setFacts([
    { id: "f1", fact: "Maya designs brand identities for startups.", sourceUrl: "https://maya.example.com/work" },
    { id: "f2", fact: "Brand sprints start at $6,000.", sourceUrl: "https://maya.example.com/pricing" },
  ]);
  await w.owner.setRules(rules.map((s, i) => ({ id: `r${i}`, policy: compileRule(s), active: true })));
  await w.owner.setSettings({ timezone: "UTC", access: { mcp: true, a2a: true, rest: true } });
}

/** The visitor's half of a request: check the form the assistant showed and send it. */
export async function sendDrafts(w: ReturnType<typeof makeWorld>, events: { event: string; data: any }[], thread?: { threadId: string; deviceToken: string }) {
  const t = events.find((e) => e.event === "thread")?.data ?? thread;
  const sent: any[] = [];
  for (const { event, data } of events) {
    if (event !== "card" || data.card.kind !== "request_form") continue;
    const res = await share(w, t, { ...data.card.prefill, ...(data.card.slot ? { slot: data.card.slot.start } : {}) });
    sent.push(await res.json());
  }
  return sent;
}

/** Review then submit, as the widget does. */
export async function share(w: ReturnType<typeof makeWorld>, t: { threadId: string; deviceToken: string }, fields: Record<string, unknown>) {
  const brief = { kind: "meeting", ...fields };
  const review = await w.call("/api/briefs/review", { method: "POST", device: t.deviceToken, json: { threadId: t.threadId, brief } });
  if (review.status !== 200) return review;
  const { reviewToken } = (await review.json()) as { reviewToken: string };
  return w.call("/api/briefs/submit", { method: "POST", device: t.deviceToken, json: { threadId: t.threadId, brief, reviewToken } });
}

/** Parse an SSE response body into events. */
export async function readSse(res: Response) {
  const text = await res.text();
  return text.split("\n\n").filter(Boolean).map((blk) => {
    const ev = /event: (.*)/.exec(blk)?.[1] ?? ""; const data = JSON.parse(/data: (.*)/.exec(blk)?.[1] ?? "null");
    return { event: ev, data };
  });
}
