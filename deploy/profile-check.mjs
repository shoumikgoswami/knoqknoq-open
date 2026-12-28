// Visitors talk to the model behind this profile, so it must be able to do nothing but reply.
// No YAML library: it reads only the few top-level blocks that matter, and refuses when in doubt.

/** A top-level block: what follows the key on its line, and the indented lines under it. */
function block(config, name) {
  const lines = config.replace(/\r/g, "").split("\n");
  const at = lines.findIndex((l) => l.startsWith(`${name}:`));
  if (at < 0) return null;
  const body = [];
  for (const l of lines.slice(at + 1)) {
    if (/^\s*(#.*)?$/.test(l)) continue;
    if (!/^(\s|-)/.test(l)) break;
    body.push(l);
  }
  return { inline: lines[at].slice(name.length + 1).replace(/#.*/, "").trim(), body };
}
const empty = (b) => !b || (/^(|\{\}|\[\]|null|~)$/.test(b.inline) && !b.body.length);

/** Why this profile must not face visitors, or null. `plugins` is what its plugins folder holds. */
export function unsafeReason(config, plugins) {
  const tools = block(config, "platform_toolsets");
  if (!tools?.body.some((l) => /^\s+api_server:\s*\[\]\s*$/.test(l))) return "set platform_toolsets.api_server to []";
  const memory = block(config, "memory");
  for (const key of ["memory_enabled", "user_profile_enabled"]) {
    if (!memory?.body.some((l) => new RegExp(`^\\s+${key}:\\s*false\\s*$`).test(l))) return `set memory.${key} to false`;
  }
  if (!empty(block(config, "mcp_servers"))) return "it has MCP servers (mcp_servers), which visitors could reach";
  const enabled = block(config, "plugins")?.body ?? [];
  const at = enabled.findIndex((l) => /^\s+enabled:/.test(l));
  if (at >= 0 && (!/enabled:\s*(\[\])?\s*$/.test(enabled[at]) || /^\s*-/.test(enabled[at + 1] ?? ""))) return "it has plugins switched on (plugins.enabled), which visitors could reach";
  if (plugins.length) return `it has plugins installed (${plugins.join(", ")}), which visitors could reach`;
  return null;
}
