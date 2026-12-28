/** postMessage protocol between the loader (host page) and the chat iframe. Dependency free. */
import type { SiteTheme } from "./shared/theme";

export const MSG_NS = "knoqknoq";

export type ToFrame =
  | { ns: typeof MSG_NS; type: "init"; parentOrigin: string; accent?: string; greeting?: string; embedded: "bubble" | "inline" }
  | { ns: typeof MSG_NS; type: "prefill"; text: string }
  | { ns: typeof MSG_NS; type: "identify"; name?: string; email?: string }
  | { ns: typeof MSG_NS; type: "focus" }
  | { ns: typeof MSG_NS; type: "theme"; theme: SiteTheme };

export type FromFrame =
  | { ns: typeof MSG_NS; type: "ready" }
  | { ns: typeof MSG_NS; type: "request-sent" }
  | { ns: typeof MSG_NS; type: "booked" }
  | { ns: typeof MSG_NS; type: "close" };

export function isMsg(data: unknown): data is { ns: string; type: string } {
  return typeof data === "object" && data !== null && (data as { ns?: unknown }).ns === MSG_NS &&
    typeof (data as { type?: unknown }).type === "string";
}

/**
 * Strict origin check. Only an exact, normalised string match is accepted; "null" and
 * wildcards never match.
 */
export function originAllowed(origin: string, allowed: readonly string[]): boolean {
  if (!origin || origin === "null") return false;
  let o: string;
  try { o = new URL(origin).origin; } catch { return false; }
  if (o === "null") return false;
  return allowed.some((a) => {
    try { return new URL(a).origin === o; } catch { return false; }
  });
}

/** Accept an incoming message only from the expected window and origin. */
export function acceptMessage(
  ev: { origin: string; source: unknown },
  expectedOrigin: string,
  expectedSource: unknown,
): boolean {
  return ev.origin === expectedOrigin && ev.source === expectedSource && expectedSource != null;
}
