import { describe, expect, it } from "vitest";
// @ts-expect-error plain JavaScript, shared with the bridge container
import { unsafeReason } from "../../../deploy/profile-check.mjs";

const safe = "model:\n  default: x\nmemory:\n  memory_enabled: false\n  user_profile_enabled: false\nplatform_toolsets:\n  cli:\n  - browser\n  api_server: []\n";

describe("the visitor profile check", () => {
  it("accepts a profile that can only reply", () => {
    expect(unsafeReason(safe, [])).toBeNull();
    expect(unsafeReason(`${safe}mcp_servers: {}\nplugins:\n  enabled: []\n`, [])).toBeNull();
  });

  it("refuses anything a visitor could reach", () => {
    expect(unsafeReason(safe, ["relay"])).toContain("relay");
    expect(unsafeReason(`${safe}mcp_servers:\n  notes:\n    command: x\n`, [])).toContain("MCP");
    expect(unsafeReason(`${safe}plugins:\n  enabled:\n  - relay\n`, [])).toContain("switched on");
    expect(unsafeReason(safe.replace("api_server: []", "api_server:\n  - terminal"), [])).toContain("api_server");
    expect(unsafeReason(safe.replace("memory_enabled: false", "memory_enabled: true"), [])).toContain("memory_enabled");
    expect(unsafeReason("", [])).not.toBeNull();
  });
});
