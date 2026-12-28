// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/loader/config";
import { mount } from "../src/loader/instance";

const cfg = () => parseConfig((n) => ({ "data-agent": "maya", "data-greeting": "Hi there" } as Record<string, string>)[n] ?? null, "https://maya.example.com")!;
const HOST = "https://maya.example.com";
const configResponse = (allowed: string[]) => ({ ok: true, json: async () => ({ allowedOrigins: allowed }) }) as Response;
const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => { document.body.innerHTML = ""; });

describe("loader", () => {
  it("sends nothing and sets no cookies before the visitor opens it", () => {
    const f = vi.fn();
    const inst = mount(cfg(), { fetchImpl: f as never });
    expect(f).not.toHaveBeenCalled();
    expect(document.cookie).toBe("");
    expect(inst.root.querySelector("iframe")).toBeNull();
    expect(inst.root.querySelector("button")).not.toBeNull();
  });

  it("loads the iframe lazily on first open, after checking the allow list", async () => {
    const f = vi.fn(async () => configResponse([location.origin]));
    const inst = mount(cfg(), { fetchImpl: f as never });
    const events: string[] = [];
    window.addEventListener("knoqknoq:opened", () => events.push("opened"));
    inst.open();
    await flush();
    expect(f).toHaveBeenCalledWith(`${HOST}/api/embed-config`, expect.objectContaining({ credentials: "omit" }));
    const frame = inst.root.querySelector("iframe")!;
    expect(frame.src.startsWith(`${HOST}/?`)).toBe(true);
    expect(frame.src).toContain("embed=bubble");
    expect(events).toEqual(["opened"]);
    inst.close();
    inst.open();
    expect(inst.root.querySelectorAll("iframe").length).toBe(1);
  });

  it("degrades to a link when the origin is not allowed", async () => {
    const inst = mount(cfg(), { fetchImpl: (async () => configResponse(["https://other.com"])) as never });
    inst.open();
    await flush();
    expect(inst.root.querySelector("iframe")).toBeNull();
    const a = inst.root.querySelector("a")!;
    expect(a.href).toBe(`${HOST}/`);
    expect(a.rel).toContain("noopener");
  });

  it("only accepts messages from the iframe window at the host origin", async () => {
    const inst = mount(cfg(), { fetchImpl: (async () => configResponse([location.origin])) as never });
    const seen: string[] = [];
    for (const n of ["request-sent", "booked"]) window.addEventListener(`knoqknoq:${n}`, () => seen.push(n));
    inst.open();
    await flush();
    const frame = inst.root.querySelector("iframe")!;
    // jsdom gives no contentWindow to frames inside a shadow tree, so supply one
    const fakeWin = { postMessage: vi.fn() };
    Object.defineProperty(frame, "contentWindow", { value: fakeWin });
    const post = fakeWin.postMessage;
    const send = (origin: string, source: unknown, type: string) =>
      window.dispatchEvent(new MessageEvent("message", { origin, source: source as Window, data: { ns: "knoqknoq", type } }));
    send("https://evil.com", fakeWin, "booked");
    send(HOST, window, "booked");
    expect(seen).toEqual([]);
    send(HOST, fakeWin, "ready");
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "init", parentOrigin: location.origin }), HOST);
    send(HOST, fakeWin, "request-sent");
    send(HOST, fakeWin, "booked");
    expect(seen).toEqual(["request-sent", "booked"]);
  });

  it("Escape closes the panel and returns focus to the launcher", async () => {
    const inst = mount(cfg(), { fetchImpl: (async () => configResponse([location.origin])) as never });
    inst.open();
    await flush();
    expect(inst.isOpen).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(inst.isOpen).toBe(false);
    expect(inst.root.activeElement).toBe(inst.root.querySelector(".btn"));
  });

  it("reserves space for the inline layout before anything loads", () => {
    const c = { ...cfg(), layout: "inline" as const };
    const box = document.createElement("div");
    document.body.append(box);
    const inst = mount(c, { container: box, height: "480px", fetchImpl: vi.fn() as never });
    const inline = inst.root.querySelector(".inline") as HTMLElement;
    expect(inline.style.getPropertyValue("--kq-h")).toBe("480px");
    expect(inst.root.querySelector("iframe")).toBeNull();
  });
});
