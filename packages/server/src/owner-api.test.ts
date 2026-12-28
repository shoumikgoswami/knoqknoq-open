import { ProviderError } from "@knoqknoq/gateway";
import { describe, expect, it } from "vitest";
import { FakeProvider, type ProviderEvent } from "@knoqknoq/gateway";
import type { z } from "zod";
import { ActivityListSchema, FactsResultSchema, FlagListSchema, FlagSchema, PreflightSchema, PreflightTestsSchema, ProfileSchema, RequestDetailSchema, RequestListSchema, RescanSchema, RuleListSchema, RuleSchema, SeedResultSchema, SETTINGS_SECTIONS, SettingsSchemas, OwnerErrorSchema } from "@knoqknoq/owner-contract";
import { INTERNAL_SECRET, baseGate, makeWorld, readSse, seed, sendDrafts } from "./testkit";
import { KvOwnerData } from "./stores";
import { createOwnerApi, decodeGateHeader, encodeGateHeader } from "./owner-api";

type World = ReturnType<typeof makeWorld>;
type Init = Parameters<World["ownerCall"]>[1];

const say = (t: string): ProviderEvent[] => [{ type: "text", delta: t }, { type: "done" }];
const submitScript = (over: object = {}): ProviderEvent[] => [
  { type: "tool_call", name: "submit_request", arguments: { visitor: { name: "Maya Lin", contact: "maya@acme.com", company: "Acme" }, need: "30 minute intro call about a brand sprint for our team", budget: "about 8000 USD", proposed_slots: ["2026-12-24T15:00:00Z"], ...over } },
  { type: "done" },
];

/** The response must be exactly the contract: parsing strips unknown keys and adds defaults, so any drift shows as a difference. */
async function exact<S extends z.ZodTypeAny>(res: Response, schema: S, status = 200): Promise<z.infer<S>> {
  const body = await res.json();
  expect(res.status, JSON.stringify(body)).toBe(status);
  const parsed = schema.parse(body);
  expect(parsed).toEqual(body);
  return parsed;
}
async function failure(res: Response, status: number, code?: string): Promise<any> {
  const body: any = await res.json();
  expect(res.status, JSON.stringify(body)).toBe(status);
  expect(OwnerErrorSchema.safeParse(body).success).toBe(true);
  if (code) expect(body.code).toBe(code);
  return body;
}
const send = (w: World, method: string, path: string, json?: unknown, extra: Init = {}) => w.ownerCall(path, { method, ...(json !== undefined ? { json } : {}), ...extra });

/** A world with one pending request that came through a real chat thread. */
async function withRequest(over: object = {}, gate: Parameters<typeof makeWorld>[0] = {}) {
  const provider = new FakeProvider([submitScript(over), say("Thanks, filed.")]);
  const w = makeWorld({ provider, ...gate }); await seed(w);
  w.state.gate = { ...w.state.gate }; // the web side sends its own snapshot; status may differ from the public one
  const ev = await readSse(await w.call("/api/chat", { method: "POST", json: { message: "book me please", timezone: "UTC" } }));
  await sendDrafts(w, ev);
  const req = (await w.owner.listRequests())[0]!;
  return { w, req, threadId: ev[0]!.data.threadId as string };
}
const idem = () => `key_${Math.random().toString(36).slice(2, 12)}`;

describe("internal auth and the gate header", () => {
  it("rejects a missing secret with 401 and a wrong one with 403, before reading anything", async () => {
    const w = makeWorld(); await seed(w);
    await failure(await w.ownerCall("/requests", { secret: null }), 401, "UNAUTHENTICATED");
    await failure(await w.ownerCall("/requests", { secret: "nope" }), 403, "FORBIDDEN");
    await failure(await w.ownerCall("/requests", { secret: INTERNAL_SECRET + "x" }), 403);
    await failure(await w.ownerCall("/requests", { secret: INTERNAL_SECRET.slice(0, -1) }), 403);
    await failure(await w.ownerCall("/requests", { secret: "" }), 401);
    expect((await w.ownerCall("/requests")).status).toBe(200);
  });

  it("fails closed when the Worker has no INTERNAL_SECRET", async () => {
    const w = makeWorld(); await seed(w);
    for (const secret of [undefined, ""]) {
      const api = createOwnerApi(w.ports, { internalSecret: secret });
      const res = await api.request(`https://x.test/_owner/agent_1/requests`, { headers: { "x-knoqknoq-internal": "", "x-knoqknoq-gate": encodeGateHeader(w.state.gate) } });
      expect(res.status).toBe(503);
      const res2 = await api.request(`https://x.test/_owner/agent_1/requests`, { headers: { "x-knoqknoq-internal": "undefined", "x-knoqknoq-gate": encodeGateHeader(w.state.gate) } });
      expect(res2.status).toBe(503);
    }
  });

  it("returns 400 for a missing, malformed or mismatched gate", async () => {
    const w = makeWorld(); await seed(w);
    await failure(await w.ownerCall("/requests", { gate: null }), 400, "BAD_GATE");
    await failure(await w.ownerCall("/requests", { gate: "not base64 !!" }), 400, "BAD_GATE");
    await failure(await w.ownerCall("/requests", { gate: btoa(JSON.stringify({ agentId: "agent_1" })) }), 400, "BAD_GATE"); // incomplete snapshot
    await failure(await w.ownerCall("/requests", { gate: btoa("not json") }), 400, "BAD_GATE");
    await failure(await w.ownerCall("/requests", { agentId: "agent_2" }), 400, "AGENT_MISMATCH"); // path says agent_2, snapshot says agent_1
    await failure(await w.ownerCall("/requests", { gate: baseGate({ agentId: "agent_2" }) }), 400, "AGENT_MISMATCH");
  });

  it("round-trips a snapshot with non-ASCII text", () => {
    const gate = baseGate({ ownerName: "Zoë Müller 田中", role: "Designer · Berlin" });
    expect(decodeGateHeader(encodeGateHeader(gate))).toMatchObject({ ownerName: "Zoë Müller 田中", role: "Designer · Berlin" });
  });

  it("is not reachable through the public app, even with the secret", async () => {
    const w = makeWorld(); await seed(w);
    const res = await w.call("/_owner/agent_1/requests", { headers: { "x-knoqknoq-internal": INTERNAL_SECRET, "x-knoqknoq-gate": encodeGateHeader(w.state.gate) } });
    expect(res.status).toBe(404);
  });

  it("returns a JSON 404 for an unknown route", async () => {
    const w = makeWorld(); await seed(w);
    await failure(await send(w, "GET", "/nope"), 404, "NOT_FOUND");
    await failure(await send(w, "GET", "/settings/billing"), 404, "NOT_FOUND");
  });
});

describe("works for an agent in any status", () => {
  for (const status of ["preview", "live", "paused"] as const) {
    it(`serves the owner while the agent is ${status}`, async () => {
      const w = makeWorld({ gate: { status, hostnameVerified: status !== "preview", entitlementActive: status !== "preview" } }); await seed(w);
      await exact(await send(w, "GET", "/requests"), RequestListSchema);
      await exact(await send(w, "GET", "/profile"), ProfileSchema);
      await exact(await send(w, "GET", "/rules"), RuleListSchema);
      await exact(await send(w, "GET", "/settings/access"), SettingsSchemas.access);
    });
  }
  it("still shows a preview agent as closed on the public host", async () => {
    const w = makeWorld({ gate: { status: "preview" } }); await seed(w);
    expect((await w.call("/api/embed-config")).status).toBe(404);
    expect((await send(w, "GET", "/requests")).status).toBe(200);
  });
});

describe("requests", () => {
  it("lists, filters, searches and pages, matching the contract", async () => {
    const { w } = await withRequest();
    const list = await exact(await send(w, "GET", "/requests"), RequestListSchema);
    expect(list.items).toHaveLength(1);
    expect(list.needsYouCount).toBe(1);
    expect(list.nextCursor).toBeNull();
    expect(list.items[0]).toMatchObject({ status: "pending", source: "chat", visitor: { name: "Maya Lin", company: "Acme", contact: "maya@acme.com" }, budget: "about 8000 USD", takeover: false, deleted: false, slot: { startIso: "2026-12-24T15:00:00Z", timeZone: "UTC", durationMinutes: 30 } });
    expect((await exact(await send(w, "GET", "/requests?filter=handled"), RequestListSchema)).items).toHaveLength(0);
    expect((await exact(await send(w, "GET", "/requests?filter=needs_you"), RequestListSchema)).items).toHaveLength(1);
    expect((await exact(await send(w, "GET", "/requests?q=acme"), RequestListSchema)).items).toHaveLength(1);
    expect((await exact(await send(w, "GET", "/requests?q=zzz"), RequestListSchema)).items).toHaveLength(0);
    await failure(await send(w, "GET", "/requests?filter=bogus"), 422);
    await failure(await send(w, "GET", "/requests?limit=0"), 422);
  });

  it("pages with a cursor", async () => {
    const { w, req } = await withRequest();
    for (let i = 0; i < 4; i++) await w.owner.putRequest({ ...req, id: `r_extra${i}`, need: `Another need ${i} for paging`, createdAt: req.createdAt + (i + 1) * 1000 });
    const p1 = await exact(await send(w, "GET", "/requests?limit=2"), RequestListSchema);
    expect(p1.items).toHaveLength(2); expect(p1.nextCursor).toBe("2");
    const p2 = await exact(await send(w, "GET", `/requests?limit=2&cursor=${p1.nextCursor}`), RequestListSchema);
    const p3 = await exact(await send(w, "GET", `/requests?limit=2&cursor=${p2.nextCursor}`), RequestListSchema);
    expect(p3.nextCursor).toBeNull();
    expect(new Set([...p1.items, ...p2.items, ...p3.items].map((r) => r.id)).size).toBe(5);
  });

  it("shows the detail without the transcript until the owner steps in", async () => {
    const { w, req } = await withRequest();
    const d = await exact(await send(w, "GET", `/requests/${req.id}`), RequestDetailSchema);
    expect(d.thread).toEqual([]);
    expect(d.contactSource).toBe("Chat on your page");
    await failure(await send(w, "GET", "/requests/r_missing"), 404, "NOT_FOUND");
  });

  it("approves once, books one event, replays safely, and rejects a stale revision", async () => {
    const { w, req } = await withRequest();
    const body = { decision: "approve", revision: req.revision, idempotencyKey: idem() };
    const stale = await failure(await send(w, "POST", `/requests/${req.id}/decision`, { ...body, revision: req.revision + 5 }), 409, "STALE_REVISION");
    expect(stale.message).toBeTruthy();
    const done = await exact(await send(w, "POST", `/requests/${req.id}/decision`, body), RequestDetailSchema);
    expect(done.status).toBe("handled");
    expect(w.calendar.events).toHaveLength(1);
    // the same key again, even with a now stale revision: current state, no second event
    const replay = await exact(await send(w, "POST", `/requests/${req.id}/decision`, body), RequestDetailSchema);
    expect(replay.status).toBe("handled");
    expect(w.calendar.events).toHaveLength(1);
    // a different key on a handled request is refused cleanly
    await failure(await send(w, "POST", `/requests/${req.id}/decision`, { decision: "decline", revision: done.revision, idempotencyKey: idem() }), 409, "ALREADY_DECIDED");
    expect(w.notifier.visitor.map((v) => v.kind)).toContain("confirmed");
  });

  it("approves a chosen time given as an ISO window, and books only when there is a time", async () => {
    const { w, req } = await withRequest({ proposed_slots: [] });
    const d = await exact(await send(w, "POST", `/requests/${req.id}/decision`, { decision: "approve", window: "2026-12-29T10:00:00Z", revision: req.revision, idempotencyKey: idem() }), RequestDetailSchema);
    expect(d.status).toBe("handled");
    expect(d.slot?.startIso).toBe("2026-12-29T10:00:00.000Z");
  });

  it("tells the owner when the calendar slot was just taken, and books nothing", async () => {
    const { w, req } = await withRequest();
    w.calendar.failNext = "slot_taken";
    const d = await exact(await send(w, "POST", `/requests/${req.id}/decision`, { decision: "approve", revision: req.revision, idempotencyKey: idem() }), RequestDetailSchema);
    expect(d.status).toBe("pending");
    expect(d.note).toMatch(/just taken/i);
    expect(w.calendar.events).toHaveLength(0);
  });

  it("declines and suggests another time, telling the visitor", async () => {
    const a = await withRequest();
    const declined = await exact(await send(a.w, "POST", `/requests/${a.req.id}/decision`, { decision: "decline", revision: a.req.revision, idempotencyKey: idem() }), RequestDetailSchema);
    expect(declined.status).toBe("declined");
    expect(a.w.notifier.visitor.map((v) => v.kind)).toContain("declined");

    const b = await withRequest();
    await failure(await send(b.w, "POST", `/requests/${b.req.id}/decision`, { decision: "suggest", revision: b.req.revision, idempotencyKey: idem() }), 422, "WINDOW_REQUIRED");
    const s = await exact(await send(b.w, "POST", `/requests/${b.req.id}/decision`, { decision: "suggest", window: "next week mornings", revision: b.req.revision, idempotencyKey: idem() }), RequestDetailSchema);
    expect(s.status).toBe("rescheduled");
    expect((await b.w.owner.getRequest(b.req.id))!.suggestion).toBe("next week mornings");
  });

  it("validates decision input", async () => {
    const { w, req } = await withRequest();
    const bad = await failure(await send(w, "POST", `/requests/${req.id}/decision`, { decision: "maybe", revision: 1 }), 422, "INVALID_INPUT");
    expect(bad.fields).toBeTruthy();
    await failure(await send(w, "POST", `/requests/${req.id}/decision`, { decision: "approve", revision: 1, idempotencyKey: "short" }), 422);
    await failure(await send(w, "POST", `/requests/r_missing/decision`, { decision: "decline", revision: 1, idempotencyKey: idem() }), 404, "NOT_FOUND");
  });

  it("takes over, reveals the thread, replies once per key, and hands back", async () => {
    const { w, req } = await withRequest();
    await failure(await send(w, "POST", `/requests/${req.id}/reply`, { text: "Hello", revision: req.revision, idempotencyKey: idem() }), 409, "NOT_IN_TAKEOVER");
    const t = await exact(await send(w, "POST", `/requests/${req.id}/takeover`, { action: "start", revision: req.revision, idempotencyKey: idem() }), RequestDetailSchema);
    expect(t.takeover).toBe(true);
    expect(t.thread.map((m) => m.role)).toEqual(["visitor", "assistant"]); // visible only now
    const key = idem();
    const r1 = await exact(await send(w, "POST", `/requests/${req.id}/reply`, { text: "Hi, it is Maya.", revision: req.revision, idempotencyKey: key }), RequestDetailSchema);
    expect(r1.thread.at(-1)).toMatchObject({ role: "owner", text: "Hi, it is Maya." });
    const r2 = await exact(await send(w, "POST", `/requests/${req.id}/reply`, { text: "Hi, it is Maya.", revision: req.revision, idempotencyKey: key }), RequestDetailSchema);
    expect(r2.thread.filter((m) => m.role === "owner")).toHaveLength(1);
    expect((await exact(await send(w, "GET", "/requests"), RequestListSchema)).items[0]!.takeover).toBe(true);
    const back = await exact(await send(w, "POST", `/requests/${req.id}/takeover`, { action: "handback", revision: req.revision, idempotencyKey: idem() }), RequestDetailSchema);
    expect(back.takeover).toBe(false);
    expect(back.thread).toEqual([]);
    await failure(await send(w, "POST", `/requests/${req.id}/takeover`, { action: "start", revision: 99, idempotencyKey: idem() }), 409, "STALE_REVISION");
  });

  it("flags a request whose visitor deleted the conversation", async () => {
    const { w, req, threadId } = await withRequest();
    await w.threadKvs.get(threadId)!.m.clear();
    const d = await exact(await send(w, "GET", `/requests/${req.id}`), RequestDetailSchema);
    expect(d.deleted).toBe(true);
  });

  it("explains that a machine caller has no conversation to step into", async () => {
    const w = makeWorld(); await seed(w);
    const r = await w.call("/api/v1/requests", { method: "POST", json: { visitor: { name: "Bot Co", contact: "bot@co.com" }, need: "Weekly sync about the integration work", proposed_slots: [] } });
    expect(r.status).toBe(202);
    const rec = (await w.owner.listRequests())[0]!;
    const d = await exact(await send(w, "GET", `/requests/${rec.id}`), RequestDetailSchema);
    expect(d.source).toBe("rest"); expect(d.thread).toEqual([]); expect(d.deleted).toBe(false);
    await failure(await send(w, "POST", `/requests/${rec.id}/takeover`, { action: "start", revision: rec.revision, idempotencyKey: idem() }), 409, "NO_THREAD");
  });
});

describe("rules", () => {
  it("compiles a sentence, reads it back, and the saved rule changes what the assistant does", async () => {
    const w = makeWorld(); await seed(w, []);
    expect((await exact(await send(w, "GET", "/rules"), RuleListSchema))).toEqual({ items: [], usingDefaults: true });
    const saved = await exact(await send(w, "POST", "/rules", { sentence: "No calls under $2k budget" }), RuleSchema);
    expect(saved).toMatchObject({ kind: "min_budget", readBack: "Politely decline requests with a budget under $2000.", status: "active", active: true });
    const list = await exact(await send(w, "GET", "/rules"), RuleListSchema);
    expect(list.usingDefaults).toBe(false);
    expect(list.items).toEqual([saved]);

    // the stored policy is what the evaluator uses: a $500 request is now declined by it
    const ctxRules = await w.owner.rules();
    expect(ctxRules[0]!.policy).toMatchObject({ kind: "min_budget", params: { amount: 2000 }, on_fail: "decline_politely" });
    const provider = new FakeProvider([submitScript({ budget: "$500" }), say("ok")]);
    const w2 = makeWorld({ provider }); await seed(w2, []);
    await send(w2, "POST", "/rules", { sentence: "No calls under $2k budget" });
    await sendDrafts(w2, await readSse(await w2.call("/api/chat", { method: "POST", json: { message: "hi", timezone: "UTC" } })));
    expect((await w2.owner.listRequests())[0]).toMatchObject({ status: "declined", decidedBy: "rule" });
  });

  it("only saves when the confirmed read-back still matches", async () => {
    const w = makeWorld(); await seed(w, []);
    const ok = await send(w, "POST", "/rules", { sentence: "Never Fridays", readBack: "Never offer friday." });
    expect((await exact(ok, RuleSchema)).kind).toBe("blocked_days");
    const bad = await failure(await send(w, "POST", "/rules", { sentence: "Never Fridays", readBack: "Always offer friday." }), 409, "READBACK_MISMATCH");
    expect(bad.readBack).toBe("Never offer friday.");
    expect((await w.owner.rules())).toHaveLength(1);
  });

  it("keeps an unsupported sentence as needs review and never enforces it", async () => {
    const w = makeWorld(); await seed(w, []);
    const r = await exact(await send(w, "POST", "/rules", { sentence: "Be nice to dogs" }), RuleSchema);
    expect(r).toMatchObject({ kind: "unenforceable", status: "needs_review", active: false });
    expect(r.reason).toBeTruthy();
    expect(r.readBack).toMatch(/^Needs review/);
  });

  it("edits by id, refuses unknown ids, deletes, and validates input", async () => {
    const w = makeWorld(); await seed(w, []);
    const a = await exact(await send(w, "POST", "/rules", { sentence: "Never Fridays" }), RuleSchema);
    const b = await exact(await send(w, "POST", "/rules", { id: a.id, sentence: "Never Mondays" }), RuleSchema);
    expect(b.id).toBe(a.id);
    expect((await exact(await send(w, "GET", "/rules"), RuleListSchema)).items).toHaveLength(1);
    await failure(await send(w, "POST", "/rules", { id: "rule_nope", sentence: "Never Mondays" }), 404);
    await failure(await send(w, "POST", "/rules", { sentence: "no" }), 422, "INVALID_INPUT");
    const del = await send(w, "DELETE", `/rules/${a.id}`);
    expect(del.status).toBe(204);
    expect(await del.text()).toBe("");
    await failure(await send(w, "DELETE", `/rules/${a.id}`), 404);
    expect((await exact(await send(w, "GET", "/rules"), RuleListSchema)).usingDefaults).toBe(true);
  });
});

describe("profile, facts and seed", () => {
  it("returns defaults from the snapshot for a new agent", async () => {
    const w = makeWorld({ gate: { role: "Designer" } });
    const p = await exact(await send(w, "GET", "/profile"), ProfileSchema);
    expect(p).toMatchObject({ name: "Maya Lin", role: "Designer", services: "", facts: [], manualFields: [], formality: 1, revision: 1, photoUrl: null });
  });

  it("seed writes facts and profile once, and a second seed changes nothing", async () => {
    const w = makeWorld();
    const body = {
      facts: [{ text: "Designs brand identities for startups.", sourceUrl: "https://maya.example.com/work" }, { text: "Brand sprints start at $6,000.", sourceUrl: "https://maya.example.com/pricing" }],
      profile: { role: "Designer", services: "Brand sprints and design systems.", pricing: "From $6,000.", declines: "Logo only work.", responseTime: "Replies within a day", formality: 2 },
    };
    expect(await exact(await send(w, "POST", "/seed", body), SeedResultSchema)).toEqual({ seeded: true, facts: 2 });
    const before = await exact(await send(w, "GET", "/profile"), ProfileSchema);
    expect(before).toMatchObject({ role: "Designer", services: "Brand sprints and design systems.", responseTime: "Replies within a day", formality: 2 });
    expect(before.facts.map((f) => f.text)).toEqual(["Designs brand identities for startups.", "Brand sprints start at $6,000."]);
    expect(before.facts.every((f) => f.ownerSupplied === false && f.id)).toBe(true);

    const again = await exact(await send(w, "POST", "/seed", { facts: [{ text: "Something else entirely." }], profile: { role: "Plumber" } }), SeedResultSchema);
    expect(again).toEqual({ seeded: false, facts: 2 });
    expect(await exact(await send(w, "GET", "/profile"), ProfileSchema)).toEqual(before);

    // the assistant reads what was seeded, including the text fields
    const known = (await w.owner.facts()).map((f) => f.fact);
    expect(known).toContain("Services: Brand sprints and design systems.");
    expect(known).toContain("Work I decline: Logo only work.");
    expect((await w.call("/api/embed-config")).status).toBe(200);
  });

  it("seed with nothing is valid", async () => {
    const w = makeWorld();
    expect(await exact(await send(w, "POST", "/seed", {}), SeedResultSchema)).toEqual({ seeded: true, facts: 0 });
    await failure(await send(w, "POST", "/seed", { facts: [{ text: "" }] }), 422);
  });

  it("saves the profile with a revision check and records manual edits", async () => {
    const w = makeWorld(); await send(w, "POST", "/seed", { facts: [{ text: "A fact." }], profile: { pricing: "From $6,000." } });
    const p = await exact(await send(w, "GET", "/profile"), ProfileSchema);
    const input = { name: "Maya G", role: "Designer", responseTime: "Same day", services: "Brand work", pricing: "From $6,000.", declines: "", formality: 0, revision: p.revision };
    const saved = await exact(await send(w, "PUT", "/profile", input), ProfileSchema);
    expect(saved).toMatchObject({ name: "Maya G", role: "Designer", responseTime: "Same day", formality: 0, revision: p.revision + 1 });
    expect([...saved.manualFields].sort()).toEqual(["name", "responseTime", "services"]); // role and pricing did not change
    expect((await w.owner.settings()).statusLine).toBe("Same day");
    expect((await w.owner.persona()).formality).toBe(0);
    await failure(await send(w, "PUT", "/profile", input), 409, "STALE_REVISION"); // same revision again
    await failure(await send(w, "PUT", "/profile", { ...input, name: "", revision: saved.revision }), 422, "INVALID_INPUT");
    // clearing a text field removes the fact the assistant read
    await exact(await send(w, "PUT", "/profile", { ...input, services: "", revision: saved.revision }), ProfileSchema);
    expect((await w.owner.facts()).some((f) => f.id === "pf:services")).toBe(false);
  });

  it("facts replace keeps what the owner wrote; merge upserts; neither lets a crawl overwrite a manual edit", async () => {
    const w = makeWorld();
    await send(w, "PUT", "/facts", { mode: "merge", facts: [{ id: "f_mine", text: "I never work weekends.", ownerSupplied: true }, { id: "f_a", text: "Old crawled fact", sourceUrl: "https://s.example/a" }] });
    let r = await exact(await send(w, "PUT", "/facts", { mode: "replace", facts: [{ id: "f_mine", text: "CRAWLED OVERWRITE", sourceUrl: "https://s.example/x" }, { text: "New crawled fact", sourceUrl: "https://s.example/b" }] }), FactsResultSchema);
    expect(r.facts.map((f) => f.text).sort()).toEqual(["I never work weekends.", "New crawled fact"]);
    expect(r.facts.find((f) => f.id === "f_mine")).toMatchObject({ ownerSupplied: true });
    expect(r.facts.find((f) => f.text === "New crawled fact")).toMatchObject({ ownerSupplied: false, sourceUrl: "https://s.example/b" });
    r = await exact(await send(w, "PUT", "/facts", { mode: "merge", facts: [{ id: "f_mine", text: "ANOTHER OVERWRITE" }, { text: "new crawled fact" }, { text: "Third fact" }] }), FactsResultSchema);
    expect(r.facts.map((f) => f.text).sort()).toEqual(["I never work weekends.", "New crawled fact", "Third fact"]); // duplicate text ignored
    await failure(await send(w, "PUT", "/facts", { mode: "wipe", facts: [] }), 422);
  });

  it("stages rescan changes, lists them, applies only what the owner picks, and never touches manual facts", async () => {
    const w = makeWorld();
    await send(w, "PUT", "/facts", { mode: "merge", facts: [{ id: "f1", text: "Sprints start at $6,000.", sourceUrl: "https://s.example/p" }, { id: "f2", text: "Owner wrote this", ownerSupplied: true }] });
    const staged = await exact(await send(w, "PUT", "/facts", { mode: "stage", facts: [{ id: "f1", text: "Sprints start at $7,500.", sourceUrl: "https://s.example/p" }, { id: "f2", text: "Crawler disagrees" }, { id: "f3", text: "Brand new crawled fact" }] }), FactsResultSchema);
    expect(staged.staged).toBe(2); // f1 changed, f3 new; f2 is manual
    expect(staged.facts.find((f) => f.id === "f1")!.text).toBe("Sprints start at $6,000."); // not applied yet
    const re = await exact(await send(w, "POST", "/profile", { action: "rescan" }), RescanSchema);
    expect(re.changed.map((c) => c.id).sort()).toEqual(["f1", "f3"]);
    expect(re.changed.find((c) => c.id === "f1")).toEqual({ id: "f1", before: "Sprints start at $6,000.", after: "Sprints start at $7,500.", sourceUrl: "https://s.example/p" });
    const rev = (await exact(await send(w, "GET", "/profile"), ProfileSchema)).revision;
    const applied = await exact(await send(w, "POST", "/profile", { action: "apply", ids: ["f1"] }), ProfileSchema);
    expect(applied.facts.find((f) => f.id === "f1")!.text).toBe("Sprints start at $7,500.");
    expect(applied.facts.find((f) => f.id === "f3")).toBeUndefined();
    expect(applied.facts.find((f) => f.id === "f2")!.text).toBe("Owner wrote this");
    expect(applied.revision).toBe(rev + 1);
    expect((await exact(await send(w, "POST", "/profile", { action: "rescan" }), RescanSchema)).changed.map((c) => c.id)).toEqual(["f3"]);
    await failure(await send(w, "POST", "/profile", { action: "explode" }), 422);
  });
});

describe("settings", () => {
  it("keeps all three machine doors off by default, and the doors really are closed", async () => {
    const w = makeWorld();
    const access = await exact(await send(w, "GET", "/settings/access"), SettingsSchemas.access);
    expect(access).toEqual({ mcp: false, a2a: false, rest: false, endpoint: "https://maya.example.com" });
    expect((await w.owner.settings()).autoBook).toBe(false);
    expect((await w.call("/mcp", { method: "POST", json: { jsonrpc: "2.0", id: 1, method: "initialize" } })).status).toBe(404);
    expect((await w.call("/openapi.json")).status).toBe(404);
    expect((await w.call("/.well-known/agent-card.json")).status).toBe(404);
  });

  it("opens exactly the doors the owner switches on", async () => {
    const w = makeWorld();
    const saved = await exact(await send(w, "PUT", "/settings/access", { mcp: true, a2a: false, rest: false, endpoint: "https://evil.example" }), SettingsSchemas.access);
    expect(saved).toEqual({ mcp: true, a2a: false, rest: false, endpoint: "https://maya.example.com" }); // the endpoint cannot be set by the client
    expect((await w.call("/mcp", { method: "POST", json: { jsonrpc: "2.0", id: 1, method: "initialize" } })).status).toBe(200);
    expect((await w.call("/openapi.json")).status).toBe(404);
  });

  it("serves every section with the contract's shape, and round-trips a PUT", async () => {
    const w = makeWorld();
    for (const section of SETTINGS_SECTIONS) {
      const cur = await exact(await send(w, "GET", `/settings/${section}`), SettingsSchemas[section]);
      const put = await exact(await send(w, "PUT", `/settings/${section}`, cur), SettingsSchemas[section]);
      expect(put).toEqual(section === "embed" ? { ...cur, revision: 1 } : cur);
    }
  });

  it("applies follow-ups, privacy, appearance and embed changes where the assistant reads them", async () => {
    const w = makeWorld(); await seed(w);
    await send(w, "PUT", "/settings/followups", { ownerReminder4h: false, visitorUpdate24h: true, slotNudge2d: false, confirm24h: true });
    expect((await w.owner.settings()).followUps).toEqual({ ownerReminder: false, visitorUpdate: true, slotNudge: false, callConfirmation: true });
    await send(w, "PUT", "/settings/privacy", { retentionDays: 7, paused: true });
    expect((await exact(await send(w, "GET", "/settings/privacy"), SettingsSchemas.privacy))).toEqual({ retentionDays: 7, paused: true });
    expect((await (await w.call("/api/embed-config")).json() as any).retentionDays).toBe(7);
    await send(w, "PUT", "/settings/appearance", { accent: "#112233", greeting: "Hello from the test." });
    const cfg = (await (await w.call("/api/embed-config")).json()) as any;
    expect(cfg).toMatchObject({ accent: "#112233", greeting: "Hello from the test." });
    await failure(await send(w, "PUT", "/settings/appearance", { accent: "red", greeting: "x" }), 422, "INVALID_INPUT");
    await failure(await send(w, "PUT", "/settings/privacy", { retentionDays: 5, paused: false }), 422);
  });

  it("checks the embed revision", async () => {
    const w = makeWorld();
    const cur = await exact(await send(w, "GET", "/settings/embed"), SettingsSchemas.embed);
    const next = await exact(await send(w, "PUT", "/settings/embed", { ...cur, layout: "inline", excludedPaths: ["/legal"] }), SettingsSchemas.embed);
    expect(next).toMatchObject({ layout: "inline", excludedPaths: ["/legal"], revision: 1 });
    await failure(await send(w, "PUT", "/settings/embed", { ...cur, layout: "bubble" }), 409, "STALE_REVISION");
  });

  it("will not turn auto-book on without a calendar, a contact channel and an enforceable rule", async () => {
    const w = makeWorld({ gate: { integrations: undefined } });
    const cur = await exact(await send(w, "GET", "/settings/connections"), SettingsSchemas.connections);
    expect(cur).toEqual({ calendar: { provider: null, connected: false, timeZone: "UTC" }, notify: { channel: null, verified: false }, autoBook: false });
    await failure(await send(w, "PUT", "/settings/connections", { ...cur, autoBook: true }), 409, "AUTO_BOOK_PREREQUISITES");

    const full = makeWorld({ gate: { integrations: { calendar: { kind: "calcom", eventLink: "https://cal.com/maya/intro" }, telegramChatId: 42, ownerEmail: "o@x.com" } } });
    await seed(full);
    const c2 = await exact(await send(full, "GET", "/settings/connections"), SettingsSchemas.connections);
    expect(c2).toMatchObject({ calendar: { provider: "calcom", connected: true, identity: "https://cal.com/maya/intro" }, notify: { channel: "telegram", verified: true } });
    const on = await exact(await send(full, "PUT", "/settings/connections", { ...c2, autoBook: true, calendar: { ...c2.calendar, timeZone: "Europe/London" } }), SettingsSchemas.connections);
    expect(on.autoBook).toBe(true);
    expect(on.calendar.timeZone).toBe("Europe/London");
    await failure(await send(full, "PUT", "/settings/connections", { ...c2, calendar: { ...c2.calendar, timeZone: "Mars/Olympus" } }), 422);
  });
});

describe("flags", () => {
  it("lists defaults, sets a flag, and validates names", async () => {
    const w = makeWorld();
    expect(await exact(await send(w, "GET", "/flags"), FlagListSchema)).toEqual({ items: [{ flag: "telegramPreview", enabled: false }] });
    expect(await exact(await send(w, "PUT", "/flags", { flag: "telegramPreview", enabled: true }), FlagSchema)).toEqual({ flag: "telegramPreview", enabled: true });
    expect(await exact(await send(w, "PUT", "/flags", { flag: "other_flag", enabled: true }), FlagSchema)).toEqual({ flag: "other_flag", enabled: true });
    expect((await exact(await send(w, "GET", "/flags"), FlagListSchema)).items).toEqual([{ flag: "telegramPreview", enabled: true }, { flag: "other_flag", enabled: true }]);
    await failure(await send(w, "PUT", "/flags", { flag: "bad flag!", enabled: true }), 422);
  });
});

describe("activity", () => {
  it("lists what the assistant and the owner did, filters it, and clears it", async () => {
    const { w, req } = await withRequest();
    await send(w, "POST", "/rules", { sentence: "Never Fridays" });
    await send(w, "POST", `/requests/${req.id}/decision`, { decision: "approve", revision: req.revision, idempotencyKey: idem() });
    const all = await exact(await send(w, "GET", "/activity"), ActivityListSchema);
    expect(all.items.length).toBeGreaterThanOrEqual(3);
    expect(all.items.map((a) => a.summary)).toEqual(expect.arrayContaining(["A request was filed for your review", "A request was approved", "A rule was saved"]));
    const approved = all.items.find((a) => a.outcome === "approved")!;
    expect(approved).toMatchObject({ channel: "dashboard", requestId: req.id });
    const filed = all.items.find((a) => a.outcome === "pending")!;
    expect(filed.channel).toBe("chat");
    expect((await exact(await send(w, "GET", "/activity?outcome=approved"), ActivityListSchema)).items.every((a) => a.outcome === "approved")).toBe(true);
    expect((await exact(await send(w, "GET", "/activity?channel=chat"), ActivityListSchema)).items.every((a) => a.channel === "chat")).toBe(true);
    expect((await exact(await send(w, "GET", "/activity?limit=1"), ActivityListSchema)).items).toHaveLength(1);
    expect((await exact(await send(w, "GET", "/activity?range=24h"), ActivityListSchema)).items.length).toBeGreaterThan(0);
    await failure(await send(w, "GET", "/activity?limit=500"), 422);
    await failure(await send(w, "GET", "/activity?channel=carrier_pigeon"), 422);

    const del = await send(w, "DELETE", "/activity");
    expect(del.status).toBe(204);
    const after = await exact(await send(w, "GET", "/activity"), ActivityListSchema);
    expect(after.items.map((a) => a.summary)).toEqual(["The activity log was cleared"]); // the clearing itself stays on record
  });

  it("never stores a reply body or contact details in the log", async () => {
    const { w, req } = await withRequest();
    await send(w, "POST", `/requests/${req.id}/takeover`, { action: "start", revision: req.revision, idempotencyKey: idem() });
    await send(w, "POST", `/requests/${req.id}/reply`, { text: "A very private sentence.", revision: req.revision, idempotencyKey: idem() });
    const raw = JSON.stringify(await w.owner.activity());
    expect(raw).not.toContain("private sentence");
    expect(raw).not.toContain("maya@acme.com");
  });
});


describe("the visitor questions publishing asks for", () => {
  it("runs all of them at once, records them, and picks a question the facts can answer", async () => {
    const w = makeWorld();
    await seed(w, []);
    await exact(await send(w, "POST", "/preflight/knowledge", {}), PreflightSchema);
    const before = await exact(await send(w, "GET", "/preflight"), PreflightSchema);
    expect(before.tests.some((t) => t.passed)).toBe(false);
    const run = await exact(await send(w, "POST", "/preflight/tests", {}), PreflightTestsSchema);
    expect(run.results.map((r) => r.kind)).toEqual(["allowed", "ask", "blocked"]);
    expect(run.results.every((r) => r.reply.length > 0)).toBe(true);
    expect(run.checks.tests.every((t) => t.passed)).toBe(true);
    // Changing what is shared asks for the questions again.
    await send(w, "POST", "/knowledge", { text: "Works from Lisbon.", category: "expertise" });
    expect((await exact(await send(w, "GET", "/preflight"), PreflightSchema)).tests.every((t) => t.passed)).toBe(false);
  });

  it("records nothing when the assistant cannot answer", async () => {
    // A model that cannot be reached.
    const w = makeWorld({ provider: { kind: "hosted", stream: async function* () { throw new ProviderError("UNREACHABLE", "The model is offline."); } } });
    await seed(w, []);
    await failure(await send(w, "POST", "/preflight/tests", {}), 503, "PROVIDER_UNAVAILABLE");
    expect((await exact(await send(w, "GET", "/preflight"), PreflightSchema)).tests.some((t) => t.passed)).toBe(false);
  });
});

describe("one agent never reaches another's data", () => {
  /** Two agents with separate storage behind the same ports, like two Durable Objects. */
  function twoAgents() {
    const a = makeWorld(); const b = makeWorld();
    const owners = new Map<string, KvOwnerData>([["agent_1", a.owner], ["agent_2", b.owner]]);
    const threads = new Map([["agent_1", a.ports.threads("agent_1")], ["agent_2", b.ports.threads("agent_2")]]);
    const ports = { ...a.ports, owner: (id: string) => owners.get(id)!, threads: (id: string) => threads.get(id)! };
    const api = createOwnerApi(ports, { internalSecret: INTERNAL_SECRET });
    const call = (agent: "agent_1" | "agent_2", path: string, init: RequestInit & { json?: unknown } = {}) =>
      api.request(`https://i.test/_owner/${agent}${path}`, { ...init, headers: { "content-type": "application/json", "x-knoqknoq-internal": INTERNAL_SECRET, "x-knoqknoq-gate": encodeGateHeader(baseGate({ agentId: agent, slug: agent === "agent_1" ? "maya" : "omar" })) }, body: init.json !== undefined ? JSON.stringify(init.json) : undefined });
    return { a, b, call };
  }

  it("keeps requests, rules, profile, facts, flags and activity apart", async () => {
    const { a, call } = twoAgents();
    await seed(a);
    await call("agent_1", "/seed", { method: "POST", json: { facts: [{ text: "Agent one secret fact." }], profile: { role: "One" } } });
    await call("agent_1", "/flags", { method: "PUT", json: { flag: "only_one", enabled: true } });
    await call("agent_1", "/settings/access", { method: "PUT", json: { mcp: true, a2a: true, rest: true, endpoint: "" } });

    const rules2 = await (await call("agent_2", "/rules")).json() as any;
    expect(rules2.items).toEqual([]);
    expect(JSON.stringify(await (await call("agent_2", "/profile")).json())).not.toContain("secret fact");
    expect(((await (await call("agent_2", "/flags")).json()) as any).items.map((f: any) => f.flag)).toEqual(["telegramPreview"]);
    expect(await (await call("agent_2", "/settings/access")).json()).toMatchObject({ mcp: false, a2a: false, rest: false });
    expect(((await (await call("agent_2", "/activity")).json()) as any).items).toEqual([]);
    expect(((await (await call("agent_1", "/rules")).json()) as any).items).toHaveLength(2);
  });

  it("agent two cannot see or act on agent one's request, even knowing its id", async () => {
    const { a, call } = twoAgents();
    const provider = new FakeProvider([submitScript(), say("ok")]);
    const w = makeWorld({ provider }); await seed(w);
    await sendDrafts(w, await readSse(await w.call("/api/chat", { method: "POST", json: { message: "hi", timezone: "UTC" } })));
    const req = (await w.owner.listRequests())[0]!;
    await a.owner.putRequest(req);
    expect(((await (await call("agent_1", "/requests")).json()) as any).items).toHaveLength(1);
    expect(((await (await call("agent_2", "/requests")).json()) as any).items).toHaveLength(0);
    expect((await call("agent_2", `/requests/${req.id}`)).status).toBe(404);
    expect((await call("agent_2", `/requests/${req.id}/decision`, { method: "POST", json: { decision: "decline", revision: req.revision, idempotencyKey: "abcdefgh1" } })).status).toBe(404);
    expect((await a.owner.getRequest(req.id))!.status).toBe("pending");
  });

  it("a snapshot for agent two cannot be used on agent one's path", async () => {
    const w = makeWorld(); await seed(w);
    const res = await w.ownerCall("/requests", { gate: baseGate({ agentId: "agent_2" }) });
    expect(res.status).toBe(400);
  });
});
