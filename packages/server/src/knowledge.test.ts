import { describe, it, expect } from "vitest";
import { FakeProvider } from "@knoqknoq/gateway";
import { makeWorld, readSse, seed, share } from "./testkit";
import { DAILY_ANSWERS } from "./usage";
import { markKnowledgeChanged } from "./policy";

/** Records what the model was actually given. */
function spy() {
  const seen: { system: string; messages: { role: string; content: string }[]; tools: string[] }[] = [];
  const inner = new FakeProvider();
  const provider = { stream: (a: any) => { seen.push({ system: a.system, messages: structuredClone(a.messages), tools: a.tools.map((t: any) => t.name) }); return inner.stream(a); } };
  return { provider: provider as any, seen };
}

async function world() {
  const s = spy();
  const w = makeWorld({ provider: s.provider, p1: false });
  await seed(w);
  await w.owner.setFacts([
    { id: "f1", fact: "Designs brand identities for startups.", ownerSupplied: false },
    { id: "f2", fact: "Brand sprints start at $6,000.", ownerSupplied: false },
    { id: "f3", fact: "Case study: rebuilt the Halden onboarding project.", ownerSupplied: false },
  ]);
  return { ...w, ...s };
}
const body = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
const chat = async (w: Awaited<ReturnType<typeof world>>, message: string, thread?: { threadId: string; deviceToken: string }) =>
  readSse(await w.call("/api/chat", { method: "POST", json: { message, ...thread } }));
const setPolicy = async (w: Awaited<ReturnType<typeof world>>, capabilities: object) => {
  const cur = await body(w.ownerCall("/policy"));
  return w.ownerCall("/policy", { method: "PUT", json: { revision: cur.revision, capabilities } });
};
const ALL = { expertise: "allow", examples: "allow", requests: "ask" };

describe("sharing policy", () => {
  it("starts open for public facts and rejects a stale publish", async () => {
    const w = await world();
    expect(await (await w.ownerCall("/policy")).json()).toEqual({ revision: 0, capabilities: ALL, publishedAt: null });
    expect((await setPolicy(w, { ...ALL, examples: "block" })).status).toBe(200);
    const stale = await w.ownerCall("/policy", { method: "PUT", json: { revision: 0, capabilities: ALL } });
    expect(stale.status).toBe(409);
  });

  it("never gives a restricted topic's facts to the model", async () => {
    const w = await world();
    await setPolicy(w, { ...ALL, examples: "block" });
    await chat(w, "What have you worked on?");
    expect(w.seen[0]!.system).toContain("$6,000");
    expect(w.seen[0]!.system).not.toContain("Halden");
  });

  it("turns requests off everywhere a visitor can reach them", async () => {
    const w = await world();
    await setPolicy(w, { ...ALL, requests: "block" });
    const events = await chat(w, "I'd like to book a meeting");
    expect(w.seen[0]!.tools).not.toContain("submit_request");
    expect(events.filter((e) => e.event === "card")).toHaveLength(0);
    const t = events.find((e) => e.event === "thread")!.data;
    const res = await share(w, t, { name: "Ada", email: "ada@example.test", need: "A meeting" });
    expect(res.status).toBe(403);
    const cfg = await body(w.call("/api/embed-config"));
    expect(cfg.starters).not.toContain("Request a meeting");
    expect(cfg.greeting).not.toMatch(/request a meeting/i);
  });
});

describe("knowledge", () => {
  it("stops using a withdrawn fact, including earlier replies about it", async () => {
    const w = await world();
    const first = await chat(w, "What do you charge?");
    const t = first.find((e) => e.event === "thread")!.data;
    w.tick(1000);
    const res = await w.ownerCall("/knowledge/f2", { method: "POST", json: { action: "withdraw" } });
    expect((await body(res)).items.find((f: any) => f.id === "f2").state).toBe("withdrawn");
    w.tick(1000);
    w.seen.length = 0;
    await chat(w, "And again?", t);
    expect(w.seen[0]!.system).not.toContain("$6,000");
    expect(w.seen[0]!.messages.filter((m) => m.role === "assistant")).toHaveLength(0);
    const profile = await body(w.ownerCall("/profile"));
    expect(profile.facts.map((f: any) => f.id)).not.toContain("f2");
  });

  it("does not let a rescan publish a withdrawn fact again", async () => {
    const w = await world();
    await w.ownerCall("/knowledge/f2", { method: "POST", json: { action: "withdraw" } });
    for (const mode of ["replace", "merge", "stage"] as const) {
      await w.ownerCall("/facts", { method: "PUT", json: { mode, facts: [{ text: "Brand sprints start at $6,000." }, { id: "f2", text: "Brand sprints start at $7,000." }] } });
      const items = (await body(w.ownerCall("/knowledge"))).items as { text: string; state: string }[];
      expect(items.filter((f) => f.state === "published" && /\$[67],000/.test(f.text))).toEqual([]);
    }
  });
});

describe("dry run", () => {
  const sim = (w: Awaited<ReturnType<typeof world>>, message: string) => body(w.ownerCall("/simulate", { method: "POST", json: { message } }));

  it("reports the decision and facts, and creates nothing", async () => {
    const w = await world();
    expect(await sim(w, "What do brand sprints cost?")).toMatchObject({ decision: "allowed", policyRevision: 0 });
    expect(await sim(w, "Can we book a call?")).toMatchObject({ decision: "ask" });
    await setPolicy(w, { ...ALL, examples: "block" });
    expect(await sim(w, "Tell me about the Halden onboarding")).toMatchObject({ decision: "blocked", sources: [], policyRevision: 1 });
    expect(await sim(w, "Do you like sailing?")).toMatchObject({ decision: "no_fact" });
    expect(await w.owner.listRequests()).toEqual([]);
    expect(await w.owner.listThreads()).toEqual([]);
    expect(w.notifier.owner).toEqual([]);
  });
});

describe("audit ledger", () => {
  const list = (w: Awaited<ReturnType<typeof world>>, q = "") => body(w.ownerCall(`/audit${q}`));

  it("survives clearing the activity feed, filters, and records exports", async () => {
    const w = await world();
    await setPolicy(w, { ...ALL, examples: "block" });
    await w.ownerCall("/knowledge/f2", { method: "POST", json: { action: "withdraw" } });
    await w.ownerCall("/activity", { method: "DELETE" });
    const all = (await list(w)).items;
    expect(all.map((e: any) => e.operation)).toEqual(expect.arrayContaining(["policy_published", "fact_withdrawn", "activity_cleared"]));
    expect(all.find((e: any) => e.operation === "fact_withdrawn")).toMatchObject({ factId: "f2", actor: "owner", policyRevision: 1 });
    expect((await list(w, "?actor=visitor")).items).toEqual([]);
    w.tick(1000);
    const out = await body(w.ownerCall("/audit/exports", { method: "POST", json: {} }));
    expect(out.items.length).toBe(all.length);
    expect((await list(w)).items[0].operation).toBe("audit_exported");
  });

  it("records a refused request and drops events after 90 days", async () => {
    const w = await world();
    await setPolicy(w, { ...ALL, requests: "block" });
    const t = (await chat(w, "Hello")).find((e) => e.event === "thread")!.data;
    await share(w, t, { name: "Ada", email: "ada@example.test", need: "A meeting" });
    const blocked = (await list(w, "?decision=blocked")).items;
    expect(blocked).toHaveLength(1);
    expect(JSON.stringify(blocked)).not.toContain("ada@");
    w.tick(91 * 86_400_000);
    expect((await list(w, "?decision=blocked")).items).toEqual([]);
  });
});

describe("structured enquiry", () => {
  const brief = { kind: "quote", name: "Sam Lee", email: "sam@example.org", need: "Healthcare workforce assessment", audience: { count: 5000, unit: "employees" }, questions: ["Timing and rollout approach"] };
  const start = async () => {
    const w = await world();
    const t = (await chat(w, "Can you quote?")).find((e) => e.event === "thread")!.data;
    const post = (path: string, json: object) => w.call(`/api/briefs/${path}`, { method: "POST", device: t.deviceToken, json });
    const review = () => body(post("review", { threadId: t.threadId, brief }));
    return { w, t, post, review };
  };

  it("files nothing until the reviewed fields are shared, then only once", async () => {
    const { w, t, post, review } = await start();
    const r = await review();
    expect(r.recipient).toBeTruthy();
    expect(await w.owner.listRequests()).toEqual([]);
    const changed = await post("submit", { threadId: t.threadId, brief: { ...brief, need: "Something else" }, reviewToken: r.reviewToken });
    expect(changed.status).toBe(409);
    const one = await body(post("submit", { threadId: t.threadId, brief, reviewToken: r.reviewToken }));
    const two = await body(post("submit", { threadId: t.threadId, brief, reviewToken: r.reviewToken }));
    expect(two.requestId).toBe(one.requestId);
    expect(two.reference).toBe(one.reference);
    const reqs = await w.owner.listRequests();
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatchObject({ kind: "quote", audience: { count: 5000, unit: "employees" }, consent: { id: one.reference } });
    const events = (await body(w.ownerCall("/audit"))).items;
    expect(JSON.stringify(events)).not.toContain("sam@");
    expect(events.map((e: any) => e.operation)).toContain("brief_shared");
  });

  it("expires a review and refuses unexpected fields", async () => {
    const { w, t, post, review } = await start();
    const r = await review();
    w.tick(31 * 60_000);
    expect((await post("submit", { threadId: t.threadId, brief, reviewToken: r.reviewToken })).status).toBe(410);
    expect((await post("review", { threadId: t.threadId, brief: { ...brief, marketing: true } })).status).toBe(422);
  });

  it("shows the decision and whether the visitor was told", async () => {
    const { w, t, post, review } = await start();
    const r = await review();
    const sent = await body(post("submit", { threadId: t.threadId, brief, reviewToken: r.reviewToken }));
    const rec = (await w.owner.getRequest(sent.requestId))!;
    const res = await body(w.ownerCall(`/requests/${rec.id}/decision`, { method: "POST", json: { decision: "decline", revision: rec.revision, idempotencyKey: "decline-12345" } }));
    expect(res.decision).toMatchObject({ by: "owner", delivery: "sent" });
    expect(res.consent.reference).toBe(sent.reference);
  });
});

describe("daily limit and security posture", () => {
  it("stops calling the model at the limit but keeps the request form", async () => {
    const w = await world();
    await chat(w, "Hello");
    const day = Math.floor(Date.parse((await body(w.ownerCall("/security"))).checkedAt) / 86_400_000);
    await w.owner.setSection("usage", { day, answers: DAILY_ANSWERS, refused: false });
    w.seen.length = 0;
    const events = await chat(w, "What do you charge?");
    await chat(w, "Again");
    expect(w.seen).toHaveLength(0);
    expect(events.find((e) => e.event === "card")!.data.card.kind).toBe("request_form");
    const posture = await body(w.ownerCall("/security"));
    expect(posture).toMatchObject({ publicFacts: 3, usage: { answers: DAILY_ANSWERS, limit: DAILY_ANSWERS }, last24h: { blocked: 1 } });
  });
});

describe("publish preflight", () => {
  const status = async (w: Awaited<ReturnType<typeof world>>) => body(w.ownerCall("/preflight"));
  const tried = (s: { tests: { kind: string; passed: boolean }[] }) => s.tests.filter((t) => t.passed).map((t) => t.kind);

  it("needs a fact review, published permissions and three kinds of dry run", async () => {
    const w = await world();
    expect(await status(w)).toMatchObject({ knowledge: false, permissions: false });
    await w.ownerCall("/preflight/knowledge", { method: "POST", json: {} });
    await setPolicy(w, ALL);
    for (const message of ["What do you charge?", "Can you send me a quote?", "Show me your inbox"]) await w.ownerCall("/simulate", { method: "POST", json: { message } });
    const done = await status(w);
    expect(done).toMatchObject({ knowledge: true, permissions: true });
    expect(tried(done)).toEqual(["allowed", "ask", "blocked"]);
  });

  it("ignores draft runs, and a change means testing again", async () => {
    const w = await world();
    await w.ownerCall("/simulate", { method: "POST", json: { message: "Show me your inbox", capabilities: { expertise: "block", examples: "block", requests: "block" } } });
    expect(tried(await status(w))).toEqual([]);
    await w.ownerCall("/preflight/knowledge", { method: "POST", json: {} });
    await w.ownerCall("/simulate", { method: "POST", json: { message: "Show me your inbox" } });
    expect(tried(await status(w))).toEqual(["blocked"]);
    await w.ownerCall("/knowledge", { method: "POST", json: { text: "Works in Lisbon.", category: "expertise" } });
    const after = await status(w);
    expect(after.knowledge).toBe(false);
    expect(tried(after)).toEqual([]);
  });
});

describe("remaining gaps", () => {
  it("stops a reply when sharing changes while it is being written", async () => {
    let w!: Awaited<ReturnType<typeof world>>;
    const provider = { async *stream() { yield { type: "text", text: "", delta: "Brand sprints " }; w.tick(10); await markKnowledgeChanged(w.owner, w.now()); yield { type: "text", delta: "start at $6,000." }; } };
    const base = makeWorld({ provider: provider as any, p1: false });
    await seed(base);
    w = { ...base, seen: [] };
    const events = await chat(w, "What do you charge?");
    expect(events.filter((e) => e.event === "delta").map((e) => e.data.text).join("")).toBe("Brand sprints ");
    expect(events.at(-1)).toMatchObject({ event: "error", data: { code: "withheld" } });
    expect(events.some((e) => e.event === "done")).toBe(false);
  });

  it("files no offline note while requests are turned off", async () => {
    const w = await world();
    await setPolicy(w, { ...ALL, requests: "block" });
    const res = await w.call("/api/leave-note", { method: "POST", json: { name: "Sam", email: "sam@example.org", need: "A short call" } });
    expect(res.status).toBe(403);
    expect(await w.owner.listRequests()).toHaveLength(0);
    expect(await body(w.call("/api/embed-config"))).toMatchObject({ requests: false });
  });

  it("sends a failed decision email again without deciding twice", async () => {
    const w = await world();
    await w.owner.putContact({ id: "c1", name: "Sam", email: "sam@example.org", firstChannel: "chat", firstSeen: 0 });
    await w.owner.putRequest({ id: "r1", threadId: "api:x", contactId: "c1", need: "A call", proposedSlots: [], source: "chat", status: "declined", revision: 2, decidedBy: "owner", delivery: { status: "failed", at: 0 }, createdAt: w.now(), reminded: { owner: false, visitor: false, nudge: false }, lengthMin: 30 });
    const sent = await body(w.ownerCall("/requests/r1/redeliver", { method: "POST", json: {} }));
    expect(sent.decision.delivery).toBe("sent");
    expect((await w.ownerCall("/requests/r1/redeliver", { method: "POST", json: {} })).status).toBe(409);
  });

  it("notices an altered or missing audit entry", async () => {
    const w = await world();
    await Promise.all(["a", "b", "c"].map((action, i) => w.owner.log({ actor: "owner", action, channel: "owner", result: "ok", at: w.now() + i })));
    expect(await w.owner.auditIntact()).toBe(true);
    const keys = [...w.ownerKv.m.keys()].filter((k) => k.startsWith("aud:")).sort();
    const middle = w.ownerKv.m.get(keys[1]!) as object;
    w.ownerKv.m.set(keys[1]!, { ...middle, result: "failed" });
    expect(await w.owner.auditIntact()).toBe(false);
    w.ownerKv.m.delete(keys[1]!);
    expect(await w.owner.auditIntact()).toBe(false);
  });

});
