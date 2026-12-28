import { describe, expect, it } from "vitest";
import { FakeProvider, type ProviderEvent } from "@knoqknoq/gateway";
import { makeWorld, readSse, seed, sendDrafts } from "./testkit";

const file = (over: object): ProviderEvent[] => [
  { type: "tool_call", name: "submit_request", arguments: { visitor: { name: "Maya Lin", contact: "maya@acme.com" }, need: "intro call about a brand sprint", budget: "about 8000 USD", ...over } },
  { type: "done" },
];

/** A connected calendar in the first release: no P1 flag. */
async function filed(over: object = {}) {
  const w = makeWorld({ provider: new FakeProvider([file(over), [{ type: "text", delta: "ok" }, { type: "done" }]]), p1: false, calendarOn: true });
  await seed(w);
  const events = await readSse(await w.call("/api/chat", { method: "POST", json: { message: "book me", timezone: "UTC" } }));
  await sendDrafts(w, events);
  // The visitor picked an exact time on the form, or left words.
  return { w, req: (await w.owner.listRequests())[0]! };
}
const approve = async (w: ReturnType<typeof makeWorld>, id: string, revision: number, slot?: string) =>
  (await (await w.call(`/api/requests/${id}/decision`, { method: "POST", json: { action: "approve", revision, ...(slot ? { slot } : {}) } })).json()) as any;

describe("calendar booking", () => {
  it("books on approval and tells both sides, with the meeting link", async () => {
    const { w, req } = await filed({ proposed_slots: ["2026-12-24T15:00:00Z"] });
    const r = await approve(w, req.id, req.revision, "2026-12-24T15:00:00Z");
    expect(r.request).toMatchObject({ status: "handled", bookingEventId: `ev_${req.id}` });
    expect(w.calendar.events).toHaveLength(1);
    expect((await w.owner.getRequest(req.id))!.meetLink).toBe("https://meet.google.com/abc-defg-hij");
    expect(w.notifier.booked).toHaveLength(1);
    expect(w.notifier.visitor.map((v) => v.kind)).toContain("confirmed");
  });
  it("approves a request that has no exact time without booking or failing", async () => {
    const { w, req } = await filed({ timing: "sometime next week" });
    const r = await approve(w, req.id, req.revision);
    expect(r.request.status).not.toBe("pending");
    expect(w.calendar.events).toHaveLength(0);
    expect(w.notifier.booked).toHaveLength(0);
    expect(w.notifier.visitor.map((v) => v.kind)).toContain("approved");
  });
  it("offers no times, and keeps the chat up, when the calendar cannot be read", async () => {
    const w = makeWorld({ p1: false, calendarOn: true });
    await seed(w);
    w.calendar.freeBusy = async () => { throw new Error("calendar RECONNECT_REQUIRED"); };
    const res = await w.call("/api/chat/slots", { method: "POST", json: { timezone: "UTC" } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).slots).toEqual([]);
  });
});
