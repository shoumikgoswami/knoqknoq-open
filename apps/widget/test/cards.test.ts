// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { h, render } from "preact";
import { CardView } from "../src/chat/cards";
import { cardSchema } from "../src/contract";

const show = (card: unknown) => {
  const el = document.createElement("div");
  render(h(CardView, { card: cardSchema.parse(card), ctx: { identity: {} } as never }), el);
  return el;
};
const form = (purpose?: string) => show({ kind: "request_form", purpose, dataNotice: "Maya will see this." });
const labels = (el: HTMLElement) => [...el.querySelectorAll("label")].map((l) => l.textContent);

describe("chat cards for the extra actions", () => {
  it("opens an approved link in a new tab", () => {
    const a = show({ kind: "link", title: "Price list", url: "https://x.org/p.pdf" }).querySelector("a")!;
    expect([a.getAttribute("href"), a.getAttribute("rel")]).toEqual(["https://x.org/p.pdf", "noopener noreferrer"]);
    expect(show({ kind: "link", title: "x", url: "javascript:alert(1)" }).querySelector("a")).toBeNull();
  });
  it("keeps a message form short", () => {
    const el = form("message");
    expect(el.querySelector("h3")!.textContent).toBe("Leave a message");
    expect(el.querySelector("select")).toBeNull();
    expect(labels(el).join("|")).toContain("Your message");
    expect(labels(el).join("|")).not.toContain("Budget");
  });
  it("fills in a cancellation so it can be sent as it is", () => {
    const el = form("cancel");
    expect([...el.querySelectorAll("input,textarea")].map((i) => (i as HTMLInputElement).value)).toContain("Please cancel my meeting.");
  });
  it("leaves the meeting form as it was", () => {
    const el = form();
    expect(el.querySelectorAll("option")).toHaveLength(4);
    expect(labels(el).join("|")).toContain("Budget");
  });
});
