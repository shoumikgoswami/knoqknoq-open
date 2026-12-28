import { describe, expect, it } from "vitest";
import { hostUrl, parseConfig, pathMatches } from "../src/loader/config";

const attrs = (o: Record<string, string>) => (n: string) => o[n] ?? null;

describe("loader config", () => {
  it("reads data attributes with defaults", () => {
    const c = parseConfig(attrs({ "data-agent": "maya" }), "https://hello.example.com")!;
    expect(c).toMatchObject({ agent: "maya", layout: "bubble", position: "right", open: false, hideOn: [] });
    expect(hostUrl(c)).toBe("https://hello.example.com"); // the server the loader came from
  });
  it("reads every option", () => {
    const c = parseConfig(attrs({ "data-agent": "a", "data-layout": "inline", "data-position": "left", "data-accent": "#1a73e8", "data-open": "true", "data-greeting": "Hi", "data-hide-on": "/blog/*, /legal", "data-host": "https://h.test/{agent}" }))!;
    expect(c).toMatchObject({ layout: "inline", position: "left", accent: "#1a73e8", open: true, greeting: "Hi", hideOn: ["/blog/*", "/legal"] });
    expect(hostUrl(c)).toBe("https://h.test/a");
  });
  it("rejects bad agents, bad accents and non-http hosts", () => {
    expect(parseConfig(attrs({}))).toBeNull();
    expect(parseConfig(attrs({ "data-agent": "a.b/evil" }))).toBeNull();
    expect(parseConfig(attrs({ "data-agent": "-x" }))).toBeNull();
    const c = parseConfig(attrs({ "data-agent": "a", "data-accent": "red;x", "data-host": "javascript:alert(1)" }), "https://own.test")!;
    expect(c.accent).toBeUndefined();
    expect(hostUrl(c)).toBe("https://own.test");
  });
  it("matches hide-on globs", () => {
    expect(pathMatches(["/blog/*"], "/blog/post-1")).toBe(true);
    expect(pathMatches(["/blog/*"], "/about")).toBe(false);
    expect(pathMatches(["/a.b"], "/axb")).toBe(false);
    expect(pathMatches([], "/x")).toBe(false);
  });
});
