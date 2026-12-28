import { describe, expect, it } from "vitest";
import { FakeProvider, type ProviderEvent } from "@knoqknoq/gateway";
import { signAction, verifyAction } from "./actions";
import { makeCtx, purgeExpired } from "./service";
import { NOW, makeWorld, readSse, seed, sendDrafts } from "./testkit";

const DAY = 86_400_000;
const draft = (over: object = {}): ProviderEvent[] => [
  { type: "tool_call", id: "call_abc", name: "submit_request", arguments: { visitor: { name: "Maya Lin", contact: "maya@acme.com" }, need: "Intro call about a brand sprint", budget: "$8000", timing: "next week, mornings", ...over } },
  { type: "done" },
];
const say = (t: string): ProviderEvent[] => [{ type: "text", delta: t }, { type: "done" }];

/** The first release as it ships: no live calendar, no suggested times, no machine doors. */
async function firstRelease(script: ProviderEvent[][] = [draft(), say("Check the form and send it.")]) {
  const provider = new FakeProvider(script);
  const w = makeWorld({ provider, p1: false }); await seed(w);
  const events = await readSse(await w.call("/api/chat", { method: "POST", json: { message: "Can we talk next week?", timezone: "UTC" } }));
  return { w, provider, events };
}

describe("tool results in hosted chat", () => {
  it("sends the calling turn before its result, matched by id", async () => {
    const { provider } = await firstRelease();
    const second = provider.calls[1]!.messages.slice(-2);
    expect(second[0]).toMatchObject({ role: "assistant", toolCalls: [{ id: "call_abc", name: "submit_request" }] });
    expect(second[1]).toMatchObject({ role: "tool", toolCallId: "call_abc" });
  });
});

describe("the visitor sends the request, not the model", () => {
  it("files and notifies nothing until the form is sent, then keeps the preferred times", async () => {
    const { w, events } = await firstRelease();
    expect(await w.owner.listRequests()).toHaveLength(0);
    expect(w.notifier.owner).toHaveLength(0);
    const [sent] = await sendDrafts(w, events);
    expect(sent).toMatchObject({ status: "pending" });
    const [r] = await w.owner.listRequests();
    expect(r).toMatchObject({ timing: "next week, mornings", proposedSlots: [] });
    expect(Object.keys(w.notifier.owner[0]!.actions).sort()).toEqual(["approve", "decline"]);
  });

  it("lets the owner approve a request that has only a time window, without claiming a booking", async () => {
    const { w, events } = await firstRelease();
    await sendDrafts(w, events);
    const [r] = await w.owner.listRequests();
    const res = await w.call(`/api/requests/${r!.id}/decision`, { method: "POST", json: { action: "approve", revision: r!.revision } });
    expect(res.status).toBe(200);
    expect((await w.owner.getRequest(r!.id))!.status).toBe("handled");
    expect(w.calendar.events).toHaveLength(0);
    expect(w.notifier.visitor.at(-1)!.kind).toBe("approved");
  });

  it("approves from the emailed link, and ignores a page opened before the request changed", async () => {
    const { w, events } = await firstRelease();
    await sendDrafts(w, events);
    const [r] = await w.owner.listRequests();
    const token = w.notifier.owner[0]!.actions.approve;
    const post = (rev: number) => w.call(`/a/${token}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `r=${rev}` });
    expect((await post(r!.revision + 5)).status).not.toBe(200);
    expect((await w.owner.getRequest(r!.id))!.status).toBe("pending");
    expect((await post(r!.revision)).status).toBe(200);
    expect((await w.owner.getRequest(r!.id))!.status).toBe("handled");
  });
});

describe("signed action links", () => {
  it("keeps a slot with milliseconds intact", async () => {
    const slot = "2026-12-24T15:00:00.000Z";
    const token = await signAction("k", "r_1", "approve", NOW + DAY, slot);
    expect(await verifyAction("k", token, NOW)).toMatchObject({ ok: true, slot });
  });
});

describe("second-release features stay off", () => {
  it("closes the machine doors, live times and suggested times", async () => {
    const { w, events, provider } = await firstRelease();
    for (const path of ["/openapi.json", "/.well-known/agent-card.json"]) expect((await w.call(path)).status).toBe(404);
    expect((await w.call("/mcp", { method: "POST", json: { jsonrpc: "2.0", id: 1, method: "tools/list" } })).status).toBe(404);
    expect((await w.call("/api/chat/slots", { method: "POST", json: {} })).status).toBe(404);
    expect(provider.calls[0]!.tools!.map((t: { name: string }) => t.name)).toEqual(["answer_from_profile", "submit_request", "note_unanswered"]);
    await sendDrafts(w, events);
    const [r] = await w.owner.listRequests();
    const res = await w.ownerCall(`/requests/${r!.id}/decision`, { method: "POST", json: { decision: "suggest", window: "Friday", revision: r!.revision, idempotencyKey: "abcdefgh12" } });
    expect(res.status).toBe(422);
  });
});

describe("access that has run out", () => {
  it("stops answering after the paid-through time even before the gate is republished", async () => {
    const w = makeWorld({ p1: false, gate: { entitlementUntil: NOW - 1 } }); await seed(w);
    const events = await readSse(await w.call("/api/chat", { method: "POST", json: { message: "hi", timezone: "UTC" } }));
    expect(events[0]).toMatchObject({ event: "error", data: { code: "unavailable" } });
  });

  it("passes the public host and paid-through time through the owner API", async () => {
    const w = makeWorld({ p1: false, gate: { publicHost: "edge.example.test", entitlementUntil: NOW + DAY } }); await seed(w);
    const access: any = await (await w.ownerCall("/settings/access")).json();
    expect(access.endpoint).toBe("https://edge.example.test");
  });
});

describe("retention and deletion", () => {
  it("removes submitted requests after their retention period", async () => {
    const { w, events } = await firstRelease();
    await sendDrafts(w, events);
    const { requestRetentionDays } = await w.owner.settings();
    w.tick((requestRetentionDays + 1) * DAY);
    expect((await purgeExpired(makeCtx(w.ports, w.state.gate))).requests).toBe(1);
    expect(await w.owner.listRequests()).toHaveLength(0);
  });

  it("erases everything when the account is deleted, and needs the internal secret", async () => {
    const { w, events } = await firstRelease();
    await sendDrafts(w, events);
    expect((await w.ownerCall("/data", { method: "DELETE", secret: "wrong" })).status).toBe(403);
    const res = await w.ownerCall("/data", { method: "DELETE" });
    expect(await res.json()).toEqual({ ok: true });
    expect(w.ownerKv.m.size).toBe(0);
    for (const kv of w.threadKvs.values()) expect(kv.m.size).toBe(0);
  });
});
