import { describe, expect, it } from "vitest";
import { signCallerToken, verifyCallerToken } from "./caller";
import { NOW } from "./testkit";

describe("caller tokens", () => {
  it("verify for their own site only, and expire", async () => {
    const t = await signCallerToken("s3cret", "agent_1", "claude-connector", NOW + 1000);
    expect(await verifyCallerToken("s3cret", t, "agent_1", NOW)).toEqual({ id: "claude-connector" });
    expect(await verifyCallerToken("s3cret", t, "agent_2", NOW)).toBeNull();
    expect(await verifyCallerToken("s3cret", t, "agent_1", NOW + 2000)).toBeNull();
    expect(await verifyCallerToken("wrong", t, "agent_1", NOW)).toBeNull();
    expect(await verifyCallerToken("s3cret", t + "x", "agent_1", NOW)).toBeNull();
  });
});
