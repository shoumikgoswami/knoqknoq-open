import { describe, it, expect } from "vitest";
import { cleanPageText, relevantPassages, type ProfilePage } from "@knoqknoq/core";
import { FakeProvider } from "@knoqknoq/gateway";
import { makeWorld, readSse, seed } from "./testkit";

const SITE = [
  { url: "https://maya.example.com/services", title: "Services", text: "A brand sprint takes two weeks and ends with a logo and a type system. Write to me at hello@maya.example.com or call +91 98765 43210." },
  { url: "https://maya.example.com/about", title: "About", text: "I am based in Bengaluru and work remotely with teams in Europe." },
];

async function world() {
  const provider = new FakeProvider();
  const w = makeWorld({ provider, p1: false });
  await seed(w);
  const system = () => provider.calls.at(-1)!.system;
  const ask = async (message: string) => readSse(await w.call("/api/chat", { method: "POST", json: { message, timezone: "UTC" } }));
  const read = async (pages = SITE): Promise<any> => (await w.ownerCall("/knowledge/pages", { method: "PUT", json: { pages } })).json();
  const set = (id: string, action: "publish" | "withdraw") => w.ownerCall(`/knowledge/pages/${id}`, { method: "POST", json: { action } });
  return { ...w, provider, system, ask, read, set };
}
const QUESTION = "How long does a sprint take?";

describe("website pages", () => {
  it("answers from a page only once the owner turns it on, and stops when they turn it off", async () => {
    const w = await world();
    const { pages } = await w.read();
    expect(pages.map((p: ProfilePage) => p.state)).toEqual(["pending", "pending"]);
    await w.ask(QUESTION);
    expect(w.system()).not.toContain("two weeks");

    await w.set(pages[0].id, "publish");
    await w.ask(QUESTION);
    expect(w.system()).toContain("two weeks");

    w.tick(1000);
    await w.set(pages[0].id, "withdraw");
    await w.ask(QUESTION);
    expect(w.system()).not.toContain("two weeks");
  });

  it("removes contact details before storing, and keeps prices and years", async () => {
    const w = await world();
    const { pages } = await w.read();
    expect(pages[0].text).not.toMatch(/hello@|98765/);
    expect(cleanPageText("Sprints start at $12,000,000. Founded 2019 - 2024.")).toBe("Sprints start at $12,000,000. Founded 2019 - 2024.");
  });

  it("asks for approval again when a page's text changes, and keeps it when it does not", async () => {
    const w = await world();
    const { pages } = await w.read();
    await w.set(pages[0].id, "publish");
    await w.set(pages[1].id, "publish");
    const next = await w.read([SITE[0]!, { ...SITE[1]!, text: "I moved to Lisbon." }]);
    expect(next.pages.map((p: ProfilePage) => p.state)).toEqual(["published", "pending"]);
  });

  it("uses no page while a topic is restricted", async () => {
    const w = await world();
    const { pages } = await w.read();
    await w.set(pages[0].id, "publish");
    await w.ownerCall("/policy", { method: "PUT", json: { revision: 0, capabilities: { expertise: "allow", examples: "block", requests: "ask" } } });
    await w.ask(QUESTION);
    expect(w.system()).not.toContain("two weeks");
  });

  it("counts a matching page as something to answer from in the owner's test", async () => {
    const w = await world();
    const { pages } = await w.read();
    await w.set(pages[1].id, "publish");
    const out: any = await (await w.ownerCall("/simulate", { method: "POST", json: { message: "Are you based in Bengaluru?", caller: "human" } })).json();
    expect(out.decision).toBe("allowed");
    expect(w.system()).toContain("Bengaluru");
  });

  it("finds the passage that answers, even when the question uses other words", () => {
    const pages: ProfilePage[] = [
      { id: "a", url: "https://x.dev/a", title: "About", text: "I grew up by the sea and like long walks.", state: "published" },
      { id: "b", url: "https://x.dev/b", title: "Plans", text: "Our fees start at $900 a month.", state: "published" },
    ];
    expect(relevantPassages(pages, "What would it cost?")[0]?.pageId).toBe("b");
    expect(relevantPassages(pages, "Show me your inbox")).toEqual([]);
  });
});
