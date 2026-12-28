/**
 * Cloudflare Turnstile, loaded only when the edge advertises a site key. The challenge runs in
 * Cloudflare's own frame; we only receive a one-time token. Tokens are single use, so a fresh
 * one is requested for every protected call.
 */
declare global {
  interface Window {
    turnstile?: {
      render(el: HTMLElement, o: {
        sitekey: string;
        size: "flexible";
        execution: "execute";
        appearance: "interaction-only";
        callback: (t: string) => void;
        "error-callback": () => void;
        "timeout-callback": () => void;
        "before-interactive-callback": () => void;
      }): string;
      execute(id: string): void;
      reset(id: string): void;
      remove(id: string): void;
    };
  }
}

const SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loading: Promise<void> | undefined;

function load(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = SRC; s.async = true;
    s.onload = () => resolve();
    s.onerror = () => { loading = undefined; reject(new Error("turnstile-load")); };
    document.head.appendChild(s);
  });
  return loading;
}

/** Resolves with a token, or rejects after `timeoutMs` so a blocked script never leaves the chat hanging. */
export async function getTurnstileToken(siteKey: string, timeoutMs = 15_000): Promise<string> {
  await load();
  return new Promise<string>((resolve, reject) => {
    // Nothing shows unless Cloudflare needs a click, so the box must be on screen and reachable.
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:16px;right:16px;bottom:96px;z-index:10";
    document.body.appendChild(host);
    let id = "";
    const done = (fn: () => void) => { clearTimeout(timer); try { if (id) window.turnstile?.remove(id); } catch { /* already gone */ } host.remove(); fn(); };
    const timer = setTimeout(() => done(() => reject(new Error("turnstile-timeout"))), timeoutMs);
    try {
      id = window.turnstile!.render(host, {
        sitekey: siteKey, size: "flexible", execution: "execute", appearance: "interaction-only",
        callback: (t) => done(() => resolve(t)),
        "error-callback": () => done(() => reject(new Error("turnstile-error"))),
        "timeout-callback": () => done(() => reject(new Error("turnstile-expired"))),
        // A person is being asked to click: leave the wait to Turnstile's own timeout.
        "before-interactive-callback": () => clearTimeout(timer),
      });
      window.turnstile!.execute(id);
    } catch (e) {
      done(() => reject(e));
    }
  });
}
