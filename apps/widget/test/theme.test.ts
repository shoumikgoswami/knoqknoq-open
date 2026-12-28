// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { siteVars } from "../src/chat/theme";
import { parseEmbedParams } from "../src/chat/embed";
import { parseConfig } from "../src/loader/config";
import { mount } from "../src/loader/instance";
import { cssHex, readTheme } from "../src/loader/theme";
import { ratio, resolveTheme } from "../src/shared/theme";

const cfg = (extra: Record<string, string> = {}) => parseConfig((n) => ({ "data-agent": "maya", ...extra })[n] ?? null, "https://maya.example.com")!;
const page = (css: string, body: string) => { document.head.innerHTML = `<style>${css}</style>`; document.body.innerHTML = body; };
const blueprint = () => page(
  "body{background-color:rgb(12,54,136);color:rgb(244,248,255);font-family:'IBM Plex Mono',ui-monospace,monospace}" +
  ".cta{background-color:rgb(255,224,74);color:rgb(12,54,136);border-radius:0}.quiet{background-color:rgb(21,80,182)}",
  '<a class="cta" href="/p">View</a><button class="cta">Accept</button><button class="quiet">Menu</button>',
);

afterEach(() => { document.head.innerHTML = ""; document.body.innerHTML = ""; });

describe("reading the host page", () => {
  it("takes the button colour, page colours, corners and font style", () => {
    blueprint();
    expect(readTheme(window)).toEqual({ bg: "#0c3688", ink: "#f4f8ff", accent: "#ffe04a", onAccent: "#0c3688", radius: 0, font: "mono" });
  });

  it("trusts the buttons on the first screen over demos further down", () => {
    page("body{background-color:rgb(0,0,0)}.top{background-color:rgb(0,188,255)}.demo{background-color:rgb(246,51,154)}",
      '<a class="top">Get started</a><a class="demo">1</a><a class="demo">2</a><a class="demo">3</a>');
    const box = (top: number) => ({ top, width: 120, height: 40 }) as DOMRect;
    document.querySelector<HTMLElement>(".top")!.getBoundingClientRect = () => box(100);
    for (const e of Array.from(document.querySelectorAll<HTMLElement>(".demo"))) e.getBoundingClientRect = () => box(3000);
    expect(readTheme(window).accent).toBe("#00bcff");
  });

  it("takes a declared brand colour and ignores cookie banner buttons", () => {
    page("body{background-color:rgb(255,255,255)}.ok{background-color:rgb(65,177,79)}", '<div class="cookie-notice"><button class="ok">Fine</button></div>');
    expect(readTheme(window).accent).toBe("#116149");
    document.head.innerHTML += '<meta name="theme-color" content="#d33a2c">';
    expect(readTheme(window).accent).toBe("#d33a2c");
  });

  it("uses the link colour when there are no filled buttons", () => {
    page("body{color:rgb(20,20,20);font-family:Georgia,serif}a{color:rgb(180,40,40)}", '<a href="/x">x</a>');
    const t = readTheme(window);
    expect([t.bg, t.accent, t.font]).toEqual(["#ffffff", "#b42828", "serif"]);
  });

  it("lets the owner's own accent win", () => {
    blueprint();
    expect(readTheme(window, "#ff8800").accent).toBe("#ff8800");
  });

  it("ignores see-through colours", () => {
    expect(cssHex("rgba(0, 0, 0, 0)", document)).toBeUndefined();
    expect(cssHex("rgb(0 0 0 / 30%)", document)).toBeUndefined();
    expect(cssHex("rgb(255 224 74)", document)).toBe("#ffe04a");
  });
});

describe("contrast guard", () => {
  it("replaces unreadable or hostile values", () => {
    const t = resolveTheme({ bg: "#000000", ink: "#111111", accent: "#010101", onAccent: "red;}", radius: 9999, font: "x" });
    expect(ratio(t.ink, t.bg)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(t.onAccent, t.accent)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(t.accent, t.bg)).toBeGreaterThanOrEqual(1.5);
    expect([t.radius, t.font]).toEqual([24, "sans"]);
  });

  it.each(["#ffffff", "#0c3688", "#000000", "#777777", "#ffe04a"])("keeps chat text readable on %s", (bg) => {
    const v = siteVars(resolveTheme({ bg, accent: "#c04080" }));
    for (const fg of ["--ink", "--ink2", "--muted", "--link"]) {
      expect(ratio(v[fg]!, v["--surface"]!), fg).toBeGreaterThanOrEqual(4.5);
    }
    for (const n of ["ok", "pend", "err"]) expect(ratio(v[`--${n}`]!, v[`--${n}bg`]!), n).toBeGreaterThanOrEqual(4.5);
    expect(ratio(v["--on-action"]!, v["--action"]!)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("applying it", () => {
  it("paints the button and hands the theme to the chat frame", async () => {
    blueprint();
    const inst = mount(cfg(), { fetchImpl: (async () => ({ ok: true, json: async () => ({ allowedOrigins: [location.origin] }) })) as never });
    const host = document.querySelector<HTMLElement>("[data-knoqknoq]")!;
    expect(host.style.getPropertyValue("--kq-accent")).toBe("#ffe04a");
    inst.open();
    await new Promise((r) => setTimeout(r, 0));
    const src = new URL(inst.root.querySelector("iframe")!.src);
    expect((parseEmbedParams(src.search).theme as { bg: string }).bg).toBe("#0c3688");
    inst.destroy();
  });

  it("repaints when the site switches theme", async () => {
    vi.useFakeTimers();
    page("body{background-color:rgb(255,255,255)}.dark body{background-color:rgb(0,0,0)}", "");
    const inst = mount(cfg(), { fetchImpl: vi.fn() as never });
    const host = document.querySelector<HTMLElement>("[data-knoqknoq]")!;
    document.documentElement.className = "dark";
    await vi.advanceTimersByTimeAsync(300);
    expect(host.style.getPropertyValue("--kq-bg")).toBe("#000000");
    inst.destroy();
    document.documentElement.className = "";
    vi.useRealTimers();
  });

  it("leaves the default look when data-theme is off", () => {
    blueprint();
    mount(cfg({ "data-theme": "off" }), { fetchImpl: vi.fn() as never });
    const host = document.querySelector<HTMLElement>("[data-knoqknoq]")!;
    expect(host.style.getPropertyValue("--kq-bg")).toBe("");
    expect(host.style.getPropertyValue("--kq-accent")).toBe("#151518");
  });
});
