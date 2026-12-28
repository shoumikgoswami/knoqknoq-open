export interface LoaderConfig {
  agent: string;
  layout: "bubble" | "inline";
  position: "right" | "left";
  accent?: string;
  /** Take colours, corners and font style from the host page. */
  matchSite: boolean;
  open: boolean;
  greeting?: string;
  hideOn: string[];
  /** Template for the agent host. {agent} is replaced. */
  hostBase: string;
}

const AGENT_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

type Attr = (name: string) => string | null | undefined;

/** Parse the loader's data-* attributes. Returns null when the agent is missing or invalid. */
/** `ownHost` is where the loader itself was served from: a self-hosted site talks only to that server. */
export function parseConfig(get: Attr, ownHost = ""): LoaderConfig | null {
  const agent = (get("data-agent") ?? get("agent") ?? "").trim();
  if (!AGENT_RE.test(agent)) return null;
  const layout = get("data-layout") === "inline" ? "inline" : "bubble";
  const accent = get("data-accent")?.trim();
  const hideOn = (get("data-hide-on") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  let hostBase = (get("data-host") ?? ownHost).trim();
  if (!/^https?:\/\//i.test(hostBase)) hostBase = ownHost;
  return {
    agent,
    layout,
    position: get("data-position") === "left" ? "left" : "right",
    accent: accent && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(accent) ? accent : undefined,
    matchSite: get("data-theme") !== "off",
    open: get("data-open") === "true",
    greeting: get("data-greeting")?.trim().slice(0, 140) || undefined,
    hideOn,
    hostBase,
  };
}

export function hostUrl(cfg: Pick<LoaderConfig, "agent" | "hostBase">): string {
  return cfg.hostBase.replace("{agent}", cfg.agent).replace(/\/+$/, "");
}

/** Match a path against a glob list where `*` matches any characters. */
export function pathMatches(patterns: string[], path: string): boolean {
  return patterns.some((p) => {
    const re = new RegExp("^" + p.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
    return re.test(path);
  });
}
