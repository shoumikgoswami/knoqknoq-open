import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeProvider, type ChatProvider } from "@knoqknoq/gateway";
import { readSse } from "@knoqknoq/server/testkit";
import { readConfig, readSite } from "./config";
import { buildServer, clientIp } from "./server";
import { LockedOwnerData, SqliteKV, openDatabase } from "./sqlite";

const config = readConfig({
  KNOQ_DOMAIN: "hello.example.com", KNOQ_ADMIN_TOKEN: "a".repeat(43), KNOQ_DELIVERY_TOKEN: "d".repeat(43),
  KNOQ_THREAD_KEY: "t".repeat(43), KNOQ_ACTION_KEY: "k".repeat(43), KNOQ_MODEL_URL: "https://model.invalid/v1", KNOQ_MODEL: "test",
});
const site = readSite({ ownerName: "Maya Lin", facts: [{ fact: "Maya designs brand identities." }], rules: ["Never Fridays"] });

const cleanup: (() => void)[] = [];
afterEach(() => { for (const f of cleanup.splice(0).reverse()) f(); });

function file() {
  const dir = mkdtempSync(join(tmpdir(), "knoq-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "knoq.db");
}
async function start(path: string, provider: ChatProvider = new FakeProvider()) {
  const db = openDatabase(path);
  cleanup.push(() => { if (db.isOpen) db.close(); });
  const server = await buildServer(config, site, db, { provider });
  const get = (url: string, init: RequestInit = {}) => server.publicFetch(new Request(`https://hello.example.com${url}`, { ...init, headers: { host: "hello.example.com", ...(init.headers as object) } }), "203.0.113.7");
  const post = (url: string, body: unknown, headers: object = {}) => get(url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } as Record<string, string> });
  const outbox = (token = config.KNOQ_DELIVERY_TOKEN) => server.privateFetch(new Request("http://127.0.0.1/outbox", { headers: { authorization: `Bearer ${token}` } }));
  const delivered = (ids: string[]) => server.privateFetch(new Request("http://127.0.0.1/outbox/delivered", { method: "POST", headers: { authorization: `Bearer ${config.KNOQ_DELIVERY_TOKEN}` }, body: JSON.stringify({ ids }) }));
  const messages = async () => ((await (await outbox()).json()) as { messages: { id: string; text: string }[] }).messages;
  return { server, db, get, post, outbox, delivered, messages };
}

async function submit(s: Awaited<ReturnType<typeof start>>) {
  const chat = await s.post("/api/chat", { message: "Hello", timezone: "UTC" });
  const { data: thread } = (await readSse(chat)).find((e) => e.event === "thread")!;
  const headers = { "x-device-token": thread.deviceToken };
  const brief = { kind: "meeting", name: "Sam Ray", email: "sam@example.com", need: "A rebrand" };
  const review = await s.post("/api/briefs/review", { threadId: thread.threadId, brief }, headers);
  expect(review.status, await review.clone().text()).toBe(200);
  const { reviewToken } = (await review.json()) as { reviewToken: string };
  const sent = await s.post("/api/briefs/submit", { threadId: thread.threadId, brief, reviewToken }, headers);
  expect(sent.status).toBeLessThan(300);
  return { threadId: thread.threadId as string, headers };
}

describe("node server", () => {
  it("takes a request, keeps it in the outbox until delivered, and decides it from the link after a restart", async () => {
    const path = file();
    const first = await start(path);
    await submit(first);
    expect((await first.outbox("wrong")).status).toBe(401);
    const [waiting] = await first.messages();
    const message = waiting!.text;
    expect(message).toContain("Sam Ray");
    expect(await first.messages()).toHaveLength(1); // reading it does not remove it: sending may still fail
    expect((await first.delivered([waiting!.id])).status).toBe(204);
    expect(await first.messages()).toEqual([]);
    const link = new URL(/Approve: (\S+)/.exec(message)![1]!);
    first.db.close();

    const second = await start(path);
    const page = await second.get(link.pathname);
    expect(page.status).toBe(200);
    const shown = await page.clone().text();
    for (const detail of ["Sam Ray", "sam@example.com", "A rebrand"]) expect(shown).toContain(detail);
    expect((await second.server.owner.listRequests())[0]!.status).toBe("pending"); // opening the link decides nothing
    const revision = /name="r" value="(\d+)"/.exec(await page.text())![1]!;
    const done = await second.get(link.pathname, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `r=${revision}` });
    expect(done.status).toBe(200);
    expect((await second.server.owner.listRequests())[0]!.status).not.toBe("pending");
  });

  it("guards owner routes, has no pairing route and ignores a forged address header", async () => {
    const s = await start(file());
    expect((await s.get("/api/owner/requests")).status).toBe(401);
    expect((await s.get("/api/owner/requests", { headers: { authorization: `Bearer ${config.KNOQ_ADMIN_TOKEN}` } })).status).toBe(200);
    expect((await s.post("/api/connector/pair", {})).status).toBe(404);
    let limited = 0;
    for (let i = 0; i < 25; i++) {
      const res = await s.post("/api/chat", { message: "Hi" }, { "cf-connecting-ip": `198.51.100.${i}` });
      if (res.status === 429) limited++;
    }
    expect(limited).toBeGreaterThan(0);
    expect((await s.get("/../server.ts")).status).toBe(404);
  });

  it("labels the form from the visitor's words, starts a new paragraph after an action, and drops a sent form on reload", async () => {
    let round = 0;
    const s = await start(file(), { kind: "hosted", stream: async function* () {
      if (round++ === 0) {
        yield { type: "text", delta: "I can set that up." };
        yield { type: "tool_call", name: "submit_request", arguments: { visitor: { name: "Sam Ray" }, need: "Brand sprint" } };
      } else yield { type: "text", delta: "Check the form." };
      yield { type: "done" };
    } });
    const events = await readSse(await s.post("/api/chat", { message: "I want a meeting", timezone: "UTC" }));
    const thread = events.find((e) => e.event === "thread")!.data;
    expect(events.find((e) => e.event === "card")!.data.card.prefill.kind).toBe("meeting");
    expect(events.filter((e) => e.event === "delta").map((e) => e.data.text).join("")).toBe("I can set that up.\n\nCheck the form.");

    const headers = { "x-device-token": thread.deviceToken };
    const forms = async () => ((await (await s.get("/api/thread/messages", { headers })).json()) as any).messages.filter((m: any) => m.card?.kind === "request_form");
    expect(await forms()).toHaveLength(1);
    const brief = { kind: "meeting", name: "Sam Ray", email: "sam@example.com", need: "Brand sprint" };
    const review = await (await s.post("/api/briefs/review", { threadId: thread.threadId, brief }, headers)).json() as { reviewToken: string };
    await s.post("/api/briefs/submit", { threadId: thread.threadId, brief, reviewToken: review.reviewToken }, headers);
    expect(await forms()).toEqual([]);
  });

  it("applies only one of two decisions made at the same time", async () => {
    const db = openDatabase(file());
    cleanup.push(() => db.close());
    const owner = new LockedOwnerData(new SqliteKV(db, "owner"));
    await owner.putRequest({ id: "r1", revision: 1 } as never);
    const results = await Promise.all([owner.casRequest({ id: "r1", revision: 2 } as never, 1), owner.casRequest({ id: "r1", revision: 2 } as never, 1)]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("reads the proxy's address only when a proxy is trusted", () => {
    expect(clientIp(false, "1.2.3.4", "10.0.0.1")).toBe("10.0.0.1");
    expect(clientIp(true, "6.6.6.6, 1.2.3.4", "10.0.0.1")).toBe("1.2.3.4");
    expect(clientIp(true, undefined, "10.0.0.1")).toBe("10.0.0.1");
  });
});
