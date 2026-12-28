import { acceptMessage, isMsg, MSG_NS, originAllowed, type FromFrame, type ToFrame } from "../protocol";

export interface EmbedParams { embed?: "bubble" | "inline"; parent?: string; theme?: unknown }

export function parseEmbedParams(search: string): EmbedParams {
  const q = new URLSearchParams(search);
  const e = q.get("embed");
  const embed = e === "bubble" || e === "inline" ? e : undefined;
  let parent: string | undefined;
  const p = q.get("parent");
  if (p) { try { parent = new URL(p).origin; if (parent === "null") parent = undefined; } catch { /* ignore */ } }
  let theme: unknown;
  const t = q.get("theme");
  if (embed && t) { try { theme = JSON.parse(t); } catch { /* ignore */ } }
  return { embed, parent, ...(theme ? { theme } : {}) };
}

/** An embedded frame is allowed only when its claimed parent origin is on the agent's allow-list. */
export function embedAllowed(params: EmbedParams, allowedOrigins: readonly string[]): boolean {
  if (!params.embed) return true; // full page
  if (!params.parent) return false;
  return originAllowed(params.parent, allowedOrigins);
}

export interface Bridge { post(m: Omit<FromFrame, "ns">): void; dispose(): void }

/**
 * Talk to the host page. Messages go only to `parentOrigin` (the browser enforces the target),
 * and are accepted only from window.parent at exactly that origin.
 */
export function createBridge(
  win: Window,
  parentOrigin: string,
  onMessage: (m: ToFrame) => void,
): Bridge {
  const handler = (ev: MessageEvent) => {
    if (!acceptMessage(ev, parentOrigin, win.parent)) return;
    if (!isMsg(ev.data)) return;
    const m = ev.data as ToFrame;
    if (m.type === "init" && m.parentOrigin !== parentOrigin) return;
    onMessage(m);
  };
  win.addEventListener("message", handler);
  return {
    post: (m) => win.parent.postMessage({ ns: MSG_NS, ...m }, parentOrigin),
    dispose: () => win.removeEventListener("message", handler),
  };
}
