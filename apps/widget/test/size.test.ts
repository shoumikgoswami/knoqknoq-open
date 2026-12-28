import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script
import { check, LOADER_LIMIT, gz } from "../scripts/check-size.mjs";

describe("size budgets", () => {
  it("embed.js builds under 30 KB gzipped", () => {
    execFileSync(process.execPath, [join(__dirname, "../scripts/build-loader.mjs")], { stdio: "pipe" });
    const n = gz(join(__dirname, "../dist/cdn/embed.js"));
    expect(n).toBeLessThan(LOADER_LIMIT);
  });
  it("the checker fails above the limit", () => {
    const d = mkdtempSync(join(tmpdir(), "kq-size-"));
    mkdirSync(join(d, "cdn")); mkdirSync(join(d, "chat"));
    writeFileSync(join(d, "cdn/embed.js"), randomBytes(LOADER_LIMIT + 5000)); // incompressible
    writeFileSync(join(d, "chat/index.html"), "<html></html>");
    const fails = check(d);
    expect(fails.some((f: string) => f.includes("loader"))).toBe(true);
  });
});
