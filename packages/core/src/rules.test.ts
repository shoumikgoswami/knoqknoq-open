import { describe, expect, it } from "vitest";
import { compileRule, readBack } from "./rules";
import { RequestSchema } from "./request";

describe("compileRule", () => {
  it("compiles the spec example", () => {
    const p = compileRule("No calls under $2k budget");
    expect(p.kind).toBe("min_budget");
    expect(p.params).toEqual({ amount: 2000, currency: "USD" });
    expect(p.on_fail).toBe("decline_politely");
  });
  it("blocks days", () => {
    const p = compileRule("Never Fridays");
    expect(p.kind).toBe("blocked_days");
    expect(p.params).toEqual({ days: [5] });
  });
  it("requires a field", () => {
    const p = compileRule("Always ask for a project brief first");
    expect(p.kind).toBe("require_field");
    expect(p.params).toEqual({ field: "project brief" });
  });
  it("reads a buffer as a buffer, not a meeting length", () => {
    expect(compileRule("Keep a 15 minute buffer between calls").kind).toBe("buffer_minutes");
  });
  it("flags what it cannot enforce", () => {
    const p = compileRule("Be nice to everyone");
    expect(p.kind).toBe("unenforceable");
    expect(p.unenforceable_reason).toBeTruthy();
    expect(readBack(p)).toMatch(/Needs review/);
  });
});

describe("RequestSchema", () => {
  const ok = {
    visitor: { name: "Maya Lin", contact: "maya@acme.com", company: "Acme" },
    need: "30 minute intro call about a brand sprint",
    budget: "about 8000 USD",
    proposed_slots: ["2026-12-24T15:00:00+05:30"],
    thread_id: "t_8f2",
    confidence: 0.82,
  };
  it("accepts the spec sample", () => {
    expect(RequestSchema.safeParse(ok).success).toBe(true);
  });
  it("rejects an empty contact", () => {
    expect(RequestSchema.safeParse({ ...ok, visitor: { name: "M", contact: "" } }).success).toBe(false);
  });
});
