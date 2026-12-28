import { accentPair } from "../shared/contrast";
import { acceptMessage, isMsg, MSG_NS, originAllowed, type FromFrame, type ToFrame } from "../protocol";
import { hostUrl, type LoaderConfig } from "./config";
import { CSS } from "./styles";
import { readTheme } from "./theme";
import { FONT_STACKS, type SiteTheme } from "../shared/theme";

const READY_TIMEOUT_MS = 10000;
// Phosphor "ChatCircle", inlined to keep the loader small.
const ICON = '<svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M128,24A104,104,0,0,0,36.18,176.88L24.83,210.93a16,16,0,0,0,20.24,20.24l34.05-11.35A104,104,0,1,0,128,24Zm0,192a87.87,87.87,0,0,1-44.06-11.81,8,8,0,0,0-6.54-.67L40,216,52.47,178.6a8,8,0,0,0-.66-6.54A88,88,0,1,1,128,216Z"/></svg>';

export type EventName = "opened" | "request-sent" | "booked";

export interface Instance {
  open(): void;
  close(): void;
  prefill(text: string): void;
  identify(who: { name?: string; email?: string }): void;
  destroy(): void;
  readonly isOpen: boolean;
  readonly root: ShadowRoot;
}

export interface MountOptions {
  win?: Window & typeof globalThis;
  /** Container for the inline layout. Bubble mounts on document.body. */
  container?: HTMLElement;
  /** Height reserved for inline layout, e.g. "520px" */
  height?: string;
  fetchImpl?: typeof fetch;
}

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, cls?: string, text?: string) {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

export function mount(cfg: LoaderConfig, opts: MountOptions = {}): Instance {
  const win = opts.win ?? (window as Window & typeof globalThis);
  const doc = win.document;
  const doFetch = opts.fetchImpl ?? win.fetch.bind(win);
  const inline = cfg.layout === "inline";
  const base = hostUrl(cfg);
  const hostOrigin = new URL(base).origin;
  const hostEl = doc.createElement("div");
  hostEl.setAttribute("data-knoqknoq", cfg.agent);
  const root = hostEl.attachShadow({ mode: "open" });
  const style = doc.createElement("style");
  style.textContent = CSS;
  root.append(style);
  const wrap = el(doc, "div", cfg.position === "left" ? "l" : "r");
  root.append(wrap);

  let theme: SiteTheme | undefined;
  function paint() {
    const set = (k: string, v: string) => hostEl.style.setProperty(k, v);
    if (!cfg.matchSite) {
      const pair = accentPair(cfg.accent);
      set("--kq-accent", pair.bg);
      set("--kq-on-accent", pair.fg);
      return;
    }
    const next = readTheme(win, cfg.accent);
    if (JSON.stringify(next) === JSON.stringify(theme)) return;
    theme = next;
    set("--kq-accent", next.accent);
    set("--kq-on-accent", next.onAccent);
    set("--kq-bg", next.bg);
    set("--kq-ink", next.ink);
    set("--kq-radius", next.radius + "px");
    set("--kq-font", FONT_STACKS[next.font]);
    if (ready) post({ ns: MSG_NS, type: "theme", theme: next });
  }

  let isOpen = false;
  let started = false;
  let iframe: HTMLIFrameElement | null = null;
  let ready = false;
  let failed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const queue: ToFrame[] = [];
  let identity: { name?: string; email?: string } | undefined;
  let pendingPrefill: string | undefined;

  const launcher = inline ? null : el(doc, "button", "btn");
  const panel = inline ? el(doc, "div", "inline") : el(doc, "div", "panel off");
  if (inline) {
    panel.style.setProperty("--kq-h", opts.height ?? "520px");
  } else {
    panel.id = "kq-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Chat");
    panel.hidden = true;
  }
  let teaser: HTMLElement | null = null;
  let startBtn: HTMLButtonElement | null = null;

  if (launcher) {
    launcher.type = "button";
    launcher.setAttribute("aria-expanded", "false");
    launcher.setAttribute("aria-controls", "kq-panel");
    launcher.innerHTML = ICON + "<span>Chat</span>";
    launcher.addEventListener("click", () => (isOpen ? close() : open()));
    wrap.append(launcher, panel);
    if (cfg.greeting) {
      teaser = el(doc, "div", "tease");
      const t = el(doc, "span", undefined, cfg.greeting);
      const x = el(doc, "button", "x", "\u00d7");
      x.type = "button";
      x.setAttribute("aria-label", "Dismiss greeting");
      x.addEventListener("click", () => teaser?.remove());
      teaser.append(t, x);
      wrap.append(teaser);
    }
  } else {
    startBtn = el(doc, "button", "btn start") as HTMLButtonElement;
    startBtn.type = "button";
    startBtn.innerHTML = ICON + "<span>Start chat</span>";
    startBtn.addEventListener("click", () => open());
    panel.append(startBtn);
    wrap.append(panel);
  }

  function emit(name: EventName) {
    win.dispatchEvent(new win.CustomEvent("knoqknoq:" + name, { detail: { agent: cfg.agent } }));
  }

  function post(m: ToFrame) {
    if (iframe && ready && iframe.contentWindow) iframe.contentWindow.postMessage(m, hostOrigin);
    else queue.push(m);
  }

  function flush() {
    post({ ns: MSG_NS, type: "init", parentOrigin: win.location.origin, accent: cfg.accent, greeting: cfg.greeting, embedded: cfg.layout });
    if (theme) post({ ns: MSG_NS, type: "theme", theme });
    if (identity) post({ ns: MSG_NS, type: "identify", ...identity });
    if (pendingPrefill) post({ ns: MSG_NS, type: "prefill", text: pendingPrefill });
    for (const m of queue.splice(0)) post(m);
  }

  function fallback() {
    failed = true;
    clearTimeout(timer);
    iframe?.remove();
    iframe = null;
    startBtn?.remove();
    const box = el(doc, "div", "fb");
    box.append(doc.createTextNode("The chat could not load here. "));
    const a = doc.createElement("a");
    a.href = base + "/";
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = "Open the chat page";
    box.append(a, doc.createTextNode("."));
    panel.replaceChildren(box);
  }

  const onMessage = (ev: MessageEvent) => {
    if (!iframe || !acceptMessage(ev, hostOrigin, iframe.contentWindow)) return;
    if (!isMsg(ev.data)) return;
    const m = ev.data as FromFrame;
    if (m.type === "ready") {
      ready = true;
      clearTimeout(timer);
      flush();
      // Opened before the frame finished loading: move focus into it now that the composer exists.
      if (isOpen) {
        iframe.focus();
        post({ ns: MSG_NS, type: "focus" });
      }
    } else if (m.type === "request-sent") emit("request-sent");
    else if (m.type === "booked") emit("booked");
    else if (m.type === "close") close();
  };

  async function start() {
    started = true;
    win.addEventListener("message", onMessage);
    // The embed-config request is the first network call, and only happens after the visitor opens the chat.
    try {
      const r = await doFetch(base + "/api/embed-config", { credentials: "omit", mode: "cors" });
      if (r.ok) {
        const c = (await r.json()) as { allowedOrigins?: unknown };
        const list = Array.isArray(c.allowedOrigins) ? c.allowedOrigins.filter((x): x is string => typeof x === "string") : [];
        if (!originAllowed(win.location.origin, list)) return fallback();
      }
    } catch {
      /* Config unreachable: the iframe enforces the same allow-list itself and will show its own offline state. */
    }
    if (failed) return;
    iframe = doc.createElement("iframe");
    const q = new URLSearchParams({ embed: cfg.layout, parent: win.location.origin });
    // In the address so the frame has the right colours from its first paint.
    if (theme) q.set("theme", JSON.stringify(theme));
    iframe.src = base + "/?" + q.toString();
    iframe.title = "Chat";
    iframe.setAttribute("allow", "clipboard-write");
    iframe.setAttribute("referrerpolicy", "strict-origin");
    iframe.addEventListener("error", fallback);
    startBtn?.remove();
    panel.append(iframe);
    timer = setTimeout(() => { if (!ready) fallback(); }, READY_TIMEOUT_MS);
  }

  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && isOpen && !inline) close(); };

  function open() {
    if (isOpen) return;
    isOpen = true;
    paint();
    teaser?.remove();
    if (launcher) {
      launcher.setAttribute("aria-expanded", "true");
      panel.hidden = false;
      void panel.offsetWidth; // start transition from the closed state
      panel.classList.remove("off");
      panel.classList.add("on");
      doc.addEventListener("keydown", onKey);
    }
    if (!started) void start();
    else if (ready) post({ ns: MSG_NS, type: "focus" });
    iframe?.focus();
    emit("opened");
  }

  function close() {
    if (!isOpen || inline) return;
    isOpen = false;
    launcher!.setAttribute("aria-expanded", "false");
    panel.classList.remove("on");
    panel.classList.add("off");
    const hide = () => { if (!isOpen) panel.hidden = true; };
    const reduce = win.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduce) hide(); else setTimeout(hide, 150);
    doc.removeEventListener("keydown", onKey);
    launcher!.focus();
  }

  const mountPoint = opts.container ?? doc.body;
  mountPoint.append(hostEl);
  paint();

  // Follow a light/dark switch and styles that finish loading after us.
  let repaint: ReturnType<typeof setTimeout> | undefined;
  const later = () => { clearTimeout(repaint); repaint = setTimeout(paint, 250); };
  const watcher = cfg.matchSite ? new win.MutationObserver(later) : undefined;
  const scheme = cfg.matchSite ? win.matchMedia?.("(prefers-color-scheme: dark)") : undefined;
  if (watcher) {
    for (const node of [doc.documentElement, doc.body]) watcher.observe(node, { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-mode"] });
    scheme?.addEventListener?.("change", later);
    win.addEventListener("load", later);
  }
  if (cfg.open) open();

  return {
    open, close,
    prefill(text) { pendingPrefill = String(text).slice(0, 4000); if (ready) post({ ns: MSG_NS, type: "prefill", text: pendingPrefill }); },
    identify(who) {
      identity = { name: who.name?.slice(0, 120), email: who.email?.slice(0, 254) };
      if (ready) post({ ns: MSG_NS, type: "identify", ...identity });
    },
    destroy() {
      win.removeEventListener("message", onMessage);
      doc.removeEventListener("keydown", onKey);
      clearTimeout(timer);
      clearTimeout(repaint);
      watcher?.disconnect();
      scheme?.removeEventListener?.("change", later);
      win.removeEventListener("load", later);
      hostEl.remove();
    },
    get isOpen() { return isOpen; },
    root,
  };
}
