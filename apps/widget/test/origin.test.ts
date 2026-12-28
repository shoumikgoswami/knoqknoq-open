// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { acceptMessage, originAllowed } from "../src/protocol";
import { createBridge, embedAllowed, parseEmbedParams } from "../src/chat/embed";

describe("origin validation", () => {
  const allowed = ["https://example.com", "https://www.example.com/"];
  it("accepts exact origins only", () => {
    expect(originAllowed("https://example.com", allowed)).toBe(true);
    expect(originAllowed("https://www.example.com", allowed)).toBe(true);
    expect(originAllowed("https://evil.com", allowed)).toBe(false);
    expect(originAllowed("https://example.com.evil.com", allowed)).toBe(false);
    expect(originAllowed("http://example.com", allowed)).toBe(false);
    expect(originAllowed("https://example.com:8443", allowed)).toBe(false);
    expect(originAllowed("null", ["null"])).toBe(false);
    expect(originAllowed("", allowed)).toBe(false);
    expect(originAllowed("https://example.com", ["*"])).toBe(false);
  });
  it("acceptMessage needs matching origin and source", () => {
    const w = {};
    expect(acceptMessage({ origin: "https://a", source: w }, "https://a", w)).toBe(true);
    expect(acceptMessage({ origin: "https://b", source: w }, "https://a", w)).toBe(false);
    expect(acceptMessage({ origin: "https://a", source: {} }, "https://a", w)).toBe(false);
    expect(acceptMessage({ origin: "https://a", source: null }, "https://a", null)).toBe(false);
  });
  it("blocks embeds whose parent is not on the allow list", () => {
    const p = parseEmbedParams("?embed=bubble&parent=https%3A%2F%2Fexample.com%2Fpage");
    expect(p).toEqual({ embed: "bubble", parent: "https://example.com" });
    expect(embedAllowed(p, allowed)).toBe(true);
    expect(embedAllowed({ embed: "bubble", parent: "https://evil.com" }, allowed)).toBe(false);
    expect(embedAllowed({ embed: "bubble" }, allowed)).toBe(false);
    expect(embedAllowed({}, allowed)).toBe(true);
  });
  it("bridge ignores messages from other origins and sources, and posts only to the parent origin", () => {
    const parent = { postMessage: vi.fn() };
    const listeners: Array<(e: unknown) => void> = [];
    const win = { parent, addEventListener: (_: string, f: (e: unknown) => void) => listeners.push(f), removeEventListener: vi.fn() } as unknown as Window;
    const got = vi.fn();
    const b = createBridge(win, "https://example.com", got);
    const fire = (origin: string, source: unknown, data: unknown) => listeners[0]!({ origin, source, data });
    fire("https://evil.com", parent, { ns: "knoqknoq", type: "focus" });
    fire("https://example.com", {}, { ns: "knoqknoq", type: "focus" });
    fire("https://example.com", parent, { type: "focus" });
    fire("https://example.com", parent, { ns: "knoqknoq", type: "init", parentOrigin: "https://other.com", embedded: "bubble" });
    expect(got).not.toHaveBeenCalled();
    fire("https://example.com", parent, { ns: "knoqknoq", type: "focus" });
    expect(got).toHaveBeenCalledOnce();
    b.post({ type: "ready" });
    expect(parent.postMessage).toHaveBeenCalledWith({ ns: "knoqknoq", type: "ready" }, "https://example.com");
  });
});
