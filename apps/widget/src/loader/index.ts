import { parseConfig, pathMatches } from "./config";
import { mount, type Instance } from "./instance";

declare global {
  interface Window { Knoqknoq?: KnoqknoqApi }
}

export interface KnoqknoqApi {
  open(): void;
  close(): void;
  prefill(text: string): void;
  identify(who: { name?: string; email?: string }): void;
}

/** Read now: document.currentScript is only set while the script first runs. */
const ownHost = document.currentScript instanceof HTMLScriptElement && document.currentScript.src ? new URL(document.currentScript.src).origin : "";

let primary: Instance | undefined;
const pending: Array<(i: Instance) => void> = [];
const use = (fn: (i: Instance) => void) => (primary ? fn(primary) : void pending.push(fn));

const api: KnoqknoqApi = {
  open: () => use((i) => i.open()),
  close: () => use((i) => i.close()),
  prefill: (t) => use((i) => i.prefill(t)),
  identify: (w) => use((i) => i.identify(w)),
};

function setPrimary(i: Instance) {
  primary ??= i;
  for (const f of pending.splice(0)) f(primary);
}

function findScript(): HTMLScriptElement | null {
  const cur = document.currentScript;
  if (cur instanceof HTMLScriptElement && cur.hasAttribute("data-agent")) return cur;
  return document.querySelector<HTMLScriptElement>("script[data-agent][src*='embed']");
}

class KnoqknoqAgent extends HTMLElement {
  private inst?: Instance;
  connectedCallback() {
    if (this.inst) return;
    const cfg = parseConfig((n) => this.getAttribute(n) ?? this.getAttribute(n.replace(/^data-/, "")), ownHost);
    if (!cfg) return;
    cfg.layout = "inline";
    // Reserve space before anything loads so the page does not shift.
    this.style.display = "block";
    this.style.minHeight = this.getAttribute("height") ?? "520px";
    this.textContent = ""; // drop the no-script fallback link
    this.inst = mount(cfg, { container: this, height: this.getAttribute("height") ?? "520px" });
    setPrimary(this.inst);
  }
  disconnectedCallback() { this.inst?.destroy(); this.inst = undefined; }
}

function boot() {
  if (window.Knoqknoq) return;
  window.Knoqknoq = api;
  if (!customElements.get("knoqknoq-agent")) customElements.define("knoqknoq-agent", KnoqknoqAgent);
  const s = findScript();
  if (!s) return;
  const cfg = parseConfig((n) => s.getAttribute(n), ownHost);
  if (!cfg) return;
  if (pathMatches(cfg.hideOn, location.pathname)) return;
  if (cfg.layout === "inline") {
    const tag = document.createElement("knoqknoq-agent");
    tag.setAttribute("agent", cfg.agent);
    if (cfg.hostBase) tag.setAttribute("data-host", cfg.hostBase);
    if (cfg.accent) tag.setAttribute("data-accent", cfg.accent);
    if (cfg.open) tag.setAttribute("data-open", "true");
    if (!cfg.matchSite) tag.setAttribute("data-theme", "off");
    s.parentNode?.insertBefore(tag, s.nextSibling);
    return;
  }
  const go = () => setPrimary(mount(cfg));
  if (document.body) go(); else document.addEventListener("DOMContentLoaded", go, { once: true });
}

boot();
