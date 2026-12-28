import { describe, expect, it } from "vitest";
import { FakeProvider, type ProviderEvent } from "@knoqknoq/gateway";
import { makeWorld, readSse, seed, sendDrafts, share } from "./testkit";

const tool = (name: string, args: object): ProviderEvent[] => [{ type: "tool_call", name, arguments: args }, { type: "done" }];
const say = (text: string): ProviderEvent[] => [{ type: "text", delta: text }, { type: "done" }];
const chat = async (w: ReturnType<typeof makeWorld>, message = "hi") => readSse(await w.call("/api/chat", { method: "POST", json: { message, timezone: "UTC" } }));
const cards = (events: { event: string; data: any }[]) => events.filter((e) => e.event === "card").map((e) => e.data.card);
const on = { message: true, lead: true, change: true, share: true, questions: true, links: [{ label: "Price list", url: "https://maya.example.com/prices.pdf" }] };

async function world(turns: ProviderEvent[][], opts: { calendarOn?: boolean } = {}) {
  const w = makeWorld({ provider: new FakeProvider(turns), p1: false, ...opts });
  await seed(w);
  return w;
}
const setActions = (w: ReturnType<typeof makeWorld>, body: object = on) => w.ownerCall("/assistant/actions", { method: "PUT", json: body });
const assistant = async (w: ReturnType<typeof makeWorld>) => (await (await w.ownerCall("/assistant")).json()) as any;

describe("questions the assistant could not answer", () => {
  it("keeps the question once, without contact details, and tells the owner once a day", async () => {
    const ask = tool("note_unanswered", { question: "Do you work with charities? (from ann@x.org)" });
    const w = await world([ask, say("I do not know."), ask, say("Still not sure."), tool("note_unanswered", { question: "Where are you based?" }), say("No idea.")]);
    await chat(w); await chat(w); await chat(w);
    const { questions } = await assistant(w);
    expect(questions).toHaveLength(2);
    expect(questions.find((q: any) => q.question.startsWith("Do you"))).toMatchObject({ count: 2 });
    expect(JSON.stringify(questions)).not.toContain("ann@x.org");
    expect(w.notifier.notes).toHaveLength(1);
  });
  it("turns the owner's answer into a fact, or drops the question", async () => {
    const w = await world([tool("note_unanswered", { question: "Do you work with charities?" }), say("Not sure."), tool("note_unanswered", { question: "Where are you based?" }), say("No idea.")]);
    await chat(w); await chat(w);
    const [based, charities] = (await assistant(w)).questions;
    await w.ownerCall(`/assistant/questions/${charities.id}`, { method: "POST", json: { answer: "Yes, at a lower rate." } });
    await w.ownerCall(`/assistant/questions/${based.id}`, { method: "POST", json: {} });
    expect((await assistant(w)).questions).toEqual([]);
    expect((await w.owner.facts()).map((f) => f.fact)).toContain("Do you work with charities? Yes, at a lower rate.");
    expect((await w.owner.facts())).toHaveLength(3);
  });
});

describe("uploaded documents", () => {
  const upload = (w: ReturnType<typeof makeWorld>) =>
    w.ownerCall("/assistant/documents", { method: "POST", json: { name: "rates.md", text: "Workshop rates: a half day workshop costs 900 pounds. Call 07700 900123." } });
  it("is not used until the owner turns it on, and stops when turned off", async () => {
    const w = await world([say("a"), say("b"), say("c")]);
    const added = (await (await upload(w)).json()) as any;
    expect(added.documents[0]).toMatchObject({ title: "rates.md", state: "pending" });
    expect(added.documents[0].text).not.toContain("900123");
    const prompt = async () => { await chat(w, "what does a workshop cost?"); return (w.provider as FakeProvider).calls.at(-1)!.system; };
    expect(await prompt()).not.toContain("half day workshop");
    const id = added.documents[0].id;
    await w.ownerCall(`/assistant/documents/${id}`, { method: "POST", json: { action: "publish" } });
    expect(await prompt()).toContain("half day workshop");
    await w.ownerCall(`/assistant/documents/${id}`, { method: "POST", json: { action: "delete" } });
    expect(await prompt()).not.toContain("half day workshop");
    expect((await assistant(w)).documents).toEqual([]);
  });
});

describe("extra actions", () => {
  it("are not offered until switched on", async () => {
    const w = await world([tool("take_message", { need: "call me" }), say("ok")]);
    const events = await chat(w);
    expect(cards(events)).toEqual([]);
    const names = (w.provider as FakeProvider).calls[0]!.tools.map((t) => t.name);
    expect(names).toContain("note_unanswered");
    expect(names).not.toContain("take_message");
    expect(names).not.toContain("share_link");
  });
  it("drops links and question collecting when their switches are off", async () => {
    const w = await world([tool("note_unanswered", { question: "Where are you based?" }), say("ok")]);
    await setActions(w, { ...on, share: false, questions: false });
    await chat(w);
    const names = (w.provider as FakeProvider).calls[0]!.tools.map((t) => t.name);
    expect(names).not.toContain("share_link");
    expect(names).not.toContain("note_unanswered");
    expect((await assistant(w)).questions).toEqual([]);
  });
  it("shows only an approved link", async () => {
    const w = await world([tool("share_link", { id: "nope" }), say("ok"), tool("share_link", { id: "ln1" }), say("here")]);
    await setActions(w, { ...on, links: [{ id: "ln1", ...on.links[0] }] });
    expect(cards(await chat(w))).toEqual([]);
    expect(cards(await chat(w))).toEqual([{ kind: "link", title: "Price list", url: "https://maya.example.com/prices.pdf" }]);
  });
  it("refuses a link that is not https", async () => {
    const w = await world([]);
    expect((await setActions(w, { ...on, links: [{ label: "x", url: "javascript:alert(1)" }] })).status).toBe(422);
  });
  it("files a message outside the booking rules and settles it on approval", async () => {
    const w = await world([tool("take_message", { visitor: { name: "Ann", contact: "ann@x.org" }, need: "Loved your talk." }), say("ok")]);
    await setActions(w);
    const events = await chat(w);
    expect(cards(events)[0]).toMatchObject({ kind: "request_form", purpose: "message" });
    const t = events.find((e) => e.event === "thread")!.data;
    await share(w, t, { kind: "message", name: "Ann", email: "ann@x.org", need: "Loved your talk." });
    const [req] = await w.owner.listRequests();
    expect(req).toMatchObject({ kind: "message", need: "Message: Loved your talk.", status: "pending" });
    const r = (await (await w.call(`/api/requests/${req!.id}/decision`, { method: "POST", json: { action: "approve", revision: req!.revision } })).json()) as any;
    expect(r.request.status).toBe("handled");
    expect(w.calendar.events).toHaveLength(0);
    expect(w.notifier.booked).toHaveLength(0);
  });
});

describe("changing a booked meeting", () => {
  const book = tool("submit_request", { visitor: { name: "Maya", contact: "maya@acme.com" }, need: "intro call", budget: "8000 USD", proposed_slots: ["2026-12-24T15:00:00Z"] });
  async function booked(more: ProviderEvent[][]) {
    const w = await world([book, say("ok"), ...more], { calendarOn: true });
    await setActions(w);
    const events = await chat(w);
    await sendDrafts(w, events);
    const thread = events.find((e) => e.event === "thread")!.data;
    const first = (await w.owner.listRequests())[0]!;
    await approve(w, first.id, "2026-12-24T15:00:00Z");
    return { w, thread, first };
  }
  async function approve(w: ReturnType<typeof makeWorld>, id: string, slot?: string) {
    const revision = (await w.owner.getRequest(id))!.revision;
    return (await (await w.call(`/api/requests/${id}/decision`, { method: "POST", json: { action: "approve", revision, ...(slot ? { slot } : {}) } })).json()) as any;
  }
  const change = async (w: ReturnType<typeof makeWorld>, t: { threadId: string; deviceToken: string }, fields: object) => {
    await share(w, t, { name: "Maya", email: "maya@acme.com", ...fields });
    return (await w.owner.listRequests()).find((r) => r.changeOf || r.kind === "cancel" || r.kind === "reschedule")!;
  };

  it("cancels the calendar event only once the owner approves", async () => {
    const { w, thread, first } = await booked([]);
    const req = await change(w, thread, { kind: "cancel", need: "Please cancel my meeting." });
    expect(req).toMatchObject({ changeOf: first.id, status: "pending" });
    expect(w.calendar.cancelled).toEqual([]);
    expect((await approve(w, req.id)).request.status).toBe("handled");
    expect(w.calendar.cancelled).toEqual([`ev_${first.id}`]);
    expect((await w.owner.getRequest(first.id))!.bookingEventId).toBe("cancelled");
  });
  it("says so when the calendar will not remove it", async () => {
    const { w, thread } = await booked([]);
    const req = await change(w, thread, { kind: "cancel", need: "Please cancel my meeting." });
    w.calendar.failCancel = true;
    const r = await approve(w, req.id);
    expect(r.request.status).not.toBe("handled");
    expect(r.note).toContain("Nothing was cancelled");
  });
  it("books the new time before removing the old one", async () => {
    const { w, thread, first } = await booked([]);
    const req = await change(w, thread, { kind: "reschedule", need: "Please move it.", slot: "2026-12-29T15:00:00Z" });
    await approve(w, req.id, "2026-12-29T15:00:00Z");
    expect(w.calendar.events.map((e) => e.slot)).toContain("2026-12-29T15:00:00Z");
    expect(w.calendar.cancelled).toEqual([`ev_${first.id}`]);
  });
});
