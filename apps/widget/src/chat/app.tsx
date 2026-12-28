import { useCallback, useEffect, useMemo, useRef, useState, useLayoutEffect } from "preact/hooks";
import type { Card, EmbedConfig, Slot } from "../contract";
import type { ToFrame } from "../protocol";
import { accentPair } from "../shared/contrast";
import { resolveTheme, type SiteTheme } from "../shared/theme";
import { applySiteTheme } from "./theme";
import { ApiError, type Api } from "./api";
import { CardView, type CardCtx } from "./cards";
import { createBridge, embedAllowed, parseEmbedParams, type Bridge } from "./embed";
import { currentTimezone, initials } from "./format";
import { newOwnerReplies, restoreHistory, type Msg } from "./history";
import { LeaveNote } from "./offline";
import { PrivacyDialog } from "./privacy";
import { readEvents, takeSentences } from "./sse";
import { t } from "./strings";
import { clearStored, loadStored, saveStored } from "./storage";

type Phase = "loading" | "blocked" | "ready";

let counter = 0;
const lid = (p: string) => `${p}-${Date.now().toString(36)}-${++counter}`;

export function App({ api, tokenRef }: { api: Api; tokenRef: { current: string | undefined } }) {
  const params = useMemo(() => parseEmbedParams(location.search), []);
  const embedded = !!params.embed;
  const [phase, setPhase] = useState<Phase>("loading");
  const [cfg, setCfg] = useState<EmbedConfig | null>(null);
  const [cfgFailed, setCfgFailed] = useState(false);
  const [accentOverride, setAccentOverride] = useState<string | undefined>();
  // Colours taken from the host page. Always re-checked: they arrive from outside.
  const [siteTheme, setSiteTheme] = useState<SiteTheme | undefined>(() => (params.theme ? resolveTheme(params.theme) : undefined));
  useLayoutEffect(() => { if (siteTheme) applySiteTheme(document.documentElement, siteTheme); }, [siteTheme]);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<"" | "thinking" | "reconnecting" | "failed">("");
  const [showJump, setShowJump] = useState(false);
  const [privacy, setPrivacy] = useState(false);
  const [live, setLive] = useState<string[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const [tz, setTz] = useState(currentTimezone());
  const [identity, setIdentity] = useState<{ name?: string; email?: string }>({});
  const [hasThread, setHasThread] = useState(!!loadStored().threadId);
  const stored = useRef(loadStored());
  const bridge = useRef<Bridge | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const announced = useRef<Record<string, number>>({});
  const lastUserText = useRef<string>("");

  tokenRef.current = stored.current.deviceToken;

  const announce = (s: string) => { if (s) setLive((l) => [...l.slice(-4), s]); };

  // --- boot: config, embed origin check, resume link, restore thread
  useEffect(() => {
    let dead = false;
    (async () => {
      let c: EmbedConfig;
      try { c = await api.embedConfig(); } catch {
        if (dead) return;
        // The host page is still told the frame is up, so it can show it and the retry button.
        if (embedded && params.parent) createBridge(window, params.parent, onParent).post({ type: "ready" });
        setCfgFailed(true); setPhase("ready"); return;
      }
      if (dead) return;
      if (!embedAllowed(params, c.allowedOrigins)) { setPhase("blocked"); return; }
      setCfg(c);
      document.title = c.name;
      // On its own address there is no host page to read, so use the look saved from the owner's website.
      if (!embedded && c.theme) setSiteTheme(resolveTheme(c.theme));
      if (embedded && params.parent) {
        bridge.current = createBridge(window, params.parent, onParent);
        bridge.current.post({ type: "ready" });
      }
      const q = new URLSearchParams(location.search);
      const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
      const token = q.get("resume") ?? hash.get("resume");
      let intro: Msg[] = [{ id: "intro", role: "assistant", text: c.greeting || t.intro(c.name), complete: true }];
      if (token) {
        history.replaceState(null, "", location.pathname + (embedded ? location.search.replace(/[?&]resume=[^&]*/, "") : ""));
        try {
          const r = await api.resume(token);
          if (r.threadId && r.deviceToken) {
            stored.current = { threadId: r.threadId, deviceToken: r.deviceToken };
            tokenRef.current = r.deviceToken;
            saveStored(stored.current);
            setHasThread(true);
          }
        } catch {
          clearStored();
          stored.current = {};
          tokenRef.current = undefined;
          setHasThread(false);
          intro = [...intro, { id: "expired", role: "assistant", text: t.expired, complete: true }];
        }
      }
      if (stored.current.threadId) {
        try {
          const r = await api.messages();
          if (dead) return;
          intro = [...intro, ...r.messages.map((m) => ({ id: m.id, role: m.role, text: m.text, card: m.card, complete: m.complete ?? true }))];
        } catch (e) {
          if (e instanceof ApiError && (e.status === 401 || e.status === 404 || e.status === 410)) {
            clearStored(); stored.current = {}; tokenRef.current = undefined; setHasThread(false);
            intro = [...intro, { id: "expired", role: "assistant", text: t.expired, complete: true }];
          }
        }
      }
      setMsgs(intro);
      setPhase("ready");
    })();
    return () => { dead = true; bridge.current?.dispose(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function onParent(m: ToFrame) {
    if (m.type === "init" && m.accent) setAccentOverride(m.accent);
    else if (m.type === "theme") setSiteTheme(resolveTheme(m.theme));
    else if (m.type === "prefill") { setText(m.text); setTimeout(() => inputRef.current?.focus(), 0); }
    else if (m.type === "identify") setIdentity({ name: m.name, email: m.email });
    else if (m.type === "focus") inputRef.current?.focus();
  }

  // --- the owner can reply at any time, outside a stream: look while the tab is visible
  useEffect(() => {
    if (!hasThread || busy) return;
    const id = setInterval(async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const r = await api.messages();
        const server = r.messages.map((m) => ({ ...m, complete: m.complete ?? true }));
        setMsgs((list) => {
          const fresh = newOwnerReplies(list, server);
          if (!fresh.length) return list;
          for (const m of fresh) announce(m.text);
          return [...list, ...fresh];
        });
      } catch { /* try again on the next tick */ }
    }, 8000);
    return () => clearInterval(id);
  }, [hasThread, busy, api]);

  // --- viewport: virtual keyboard aware height
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const set = () => document.documentElement.style.setProperty("--vh", `${vv.height}px`);
    set();
    vv.addEventListener("resize", set);
    return () => vv.removeEventListener("resize", set);
  }, []);

  // --- Escape closes the bubble panel when nothing else is open
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && embedded && params.embed === "bubble" && !privacy) bridge.current?.post({ type: "close" }); };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [privacy, embedded, params.embed]);

  // --- scroll management: pinned only when at bottom (V09)
  useEffect(() => {
    const el = logRef.current;
    if (!el) return;
    if (atBottom.current) el.scrollTop = el.scrollHeight; else setShowJump(true);
  }, [msgs, status]);

  // Back to one line once the message has been sent.
  useEffect(() => { if (!text && inputRef.current) inputRef.current.style.height = ""; }, [text]);

  const onScroll = () => {
    const el = logRef.current!;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    if (atBottom.current) setShowJump(false);
  };
  const jump = () => {
    const el = logRef.current!;
    el.scrollTop = el.scrollHeight;
    atBottom.current = true;
    setShowJump(false);
    inputRef.current?.focus();
  };

  // --- message helpers
  const upsert = useCallback((id: string, fn: (m: Msg | undefined) => Msg) => {
    setMsgs((list) => {
      const i = list.findIndex((m) => m.id === id);
      if (i === -1) return [...list, fn(undefined)];
      const copy = list.slice();
      copy[i] = fn(list[i]);
      return copy;
    });
  }, []);

  const handleDelta = (id: string, d: string, from?: "assistant" | "owner") => {
    upsert(id, (m) => ({ id, role: from ?? m?.role ?? "assistant", text: (m?.text ?? "") + d, complete: false }));
    const cur = (announcedText.current[id] = (announcedText.current[id] ?? "") + d);
    const { out, next } = takeSentences(cur, announced.current[id] ?? 0);
    announced.current[id] = next;
    announce(out);
  };
  const announcedText = useRef<Record<string, string>>({});
  const finish = (id: string) => {
    const cur = announcedText.current[id] ?? "";
    const { out } = takeSentences(cur, announced.current[id] ?? 0, true);
    announce(out);
    delete announced.current[id]; delete announcedText.current[id];
    setMsgs((list) => list.map((m) => (m.id === id ? { ...m, complete: true } : m)));
  };

  async function consume(body: ReadableStream<Uint8Array>) {
    let currentId: string | undefined;
    let ended = false;
    for await (const e of readEvents(body)) {
      if (e.event === "thread") {
        stored.current = { ...e.data };
        tokenRef.current = e.data.deviceToken;
        saveStored(stored.current);
        setHasThread(true);
      } else if (e.event === "delta") {
        currentId = e.data.id;
        setStatus("");
        handleDelta(e.data.id, e.data.text, e.data.from);
      } else if (e.event === "card") {
        setStatus("");
        upsert(e.data.id, () => ({ id: e.data.id, role: "assistant", text: "", card: e.data.card, complete: true }));
      } else if (e.event === "done") {
        finish(e.data.id);
        currentId = undefined;
        ended = true;
      } else if (e.event === "error") {
        setStatus("");
        if (e.data.code === "forbidden") {
          // The stored conversation is gone. Drop it so the next message starts a new one.
          clearStored(); stored.current = {}; tokenRef.current = undefined; setHasThread(false);
          setText(lastUserText.current);
          upsert("expired", () => ({ id: "expired", role: "assistant", text: t.expired, complete: true }));
          ended = true;
          continue;
        }
        if (e.data.code === "paused" || e.data.code === "unavailable" || e.data.code === "provider_error") setUnavailable(true);
        upsert(lid("err"), () => ({ id: lid("err"), role: "assistant", text: e.data.message || t.errGeneric, complete: true }));
        ended = true;
      }
    }
    if (!ended) throw new ApiError(0, "interrupted");
    void currentId;
  }

  async function recover() {
    setStatus("reconnecting");
    const delays = [1000, 2000, 4000, 8000];
    for (const d of delays) {
      await new Promise((r) => setTimeout(r, d));
      try {
        const r = await api.messages();
        const server = r.messages.map((m) => ({ ...m, complete: m.complete ?? true }));
        let answered = false;
        await new Promise<void>((done) => setMsgs((list) => {
          const next = restoreHistory(list, server, lastUserText.current);
          answered = next.answered && server.every((m) => m.complete);
          done();
          return next.msgs;
        }));
        if (answered) { setStatus(""); setBusy(false); return; }
      } catch (e) {
        if (e instanceof ApiError && e.status && e.status < 500) break;
      }
    }
    setStatus("failed");
    setBusy(false);
  }

  async function send(raw: string) {
    const message = raw.trim();
    if (!message || busy) return;
    lastUserText.current = message;
    const vid = lid("v");
    setMsgs((l) => [...l, { id: vid, role: "visitor", text: message, complete: true }]);
    setText("");
    setBusy(true);
    setStatus("thinking");
    atBottom.current = true;
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const body = await api.chat({ threadId: stored.current.threadId, deviceToken: stored.current.deviceToken, message, timezone: tz }, ac.signal);
      await consume(body);
      setBusy(false);
      setStatus("");
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
      if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 0) {
        setStatus("");
        setBusy(false);
        if (e.status === 401 || e.status === 404 || e.status === 410) {
          clearStored(); stored.current = {}; tokenRef.current = undefined; setHasThread(false);
          upsert(lid("err"), () => ({ id: lid("err"), role: "assistant", text: t.expired, complete: true }));
        } else if (e.status === 503 || e.code === "paused") setUnavailable(true);
        else upsert(lid("err"), () => ({ id: lid("err"), role: "assistant", text: e.message || t.errGeneric, complete: true }));
        return;
      }
      await recover();
    }
  }

  // --- meeting flow
  const requestForm = (slot: Slot | undefined, durationMinutes: number) =>
    upsert(lid("form"), () => ({ id: lid("form"), role: "assistant", text: "", complete: true, card: { kind: "request_form", slot, durationMinutes, dataNotice: `${cfg?.name ?? "The owner"} will see your name, email and what you write here${slot ? ", plus the time you chose" : ""}. Your chat is not shared.` } }));

  async function bookCall() {
    if (!stored.current.threadId) return void send(t.bookCall);
    try {
      const r = await api.slots(tz);
      upsert(lid("slots"), () => ({ id: lid("slots"), role: "assistant", text: "", complete: true, card: { kind: "slots", ...r } }));
    } catch (e) {
      // No live times: the visitor gives preferred times in the form instead.
      if (e instanceof ApiError && e.status === 404) return requestForm(undefined, 30);
      upsert(lid("e"), () => ({ id: lid("e"), role: "assistant", text: t.errGeneric, complete: true }));
    }
  }

  const ctx: CardCtx = {
    ownerName: cfg?.name ?? "",
    timezone: tz,
    identity,
    bookCall,
    discuss: (name) => void send(`I'd like to discuss a project like ${name}.`),
    pickSlot: requestForm,
    changeTimezone: async (z, dur) => {
      setTz(z);
      try {
        const r = await api.slots(z, dur);
        upsert(lid("slots"), () => ({ id: lid("slots"), role: "assistant", text: "", complete: true, card: { kind: "slots", ...r } }));
      } catch { /* keep current card */ }
    },
    changeTime: () => void bookCall(),
    reviewRequest: async (brief) => {
      if (!stored.current.threadId) return t.errGeneric;
      try { return await api.reviewBrief(stored.current.threadId, brief); }
      catch (e) { return e instanceof ApiError && e.status === 0 ? t.browserOffline : t.errGeneric; }
    },
    submitRequest: async (brief, reviewToken, slot) => {
      if (!stored.current.threadId) return t.errGeneric;
      try {
        const r = await api.submitBrief(stored.current.threadId, brief, reviewToken);
        // Nothing was filed: keep the form open and say what is missing.
        if (r.status === "needs_info") return r.message ?? t.errGeneric;
        const confirmed = r.status === "confirmed";
        const declined = r.status === "declined";
        upsert(lid("out"), () => ({ id: lid("out"), role: "assistant", text: "", complete: true, card: {
          kind: "outcome",
          status: confirmed ? "confirmed" : declined ? "declined" : "pending",
          ownerName: cfg?.name ?? "",
          message: r.message ?? (confirmed ? "Your meeting is booked." : `${cfg?.name ?? "The owner"} will review your request. We'll email you an update within 24 hours.`),
          start: confirmed ? slot?.start : undefined,
        } }));
        if (!declined) bridge.current?.post({ type: "request-sent" });
        if (confirmed) bridge.current?.post({ type: "booked" });
        return null;
      } catch (e) {
        if (e instanceof ApiError && e.status === 409 && slot) { void bookCall(); return t.slotGone; }
        if (e instanceof ApiError && (e.status === 409 || e.status === 410)) return t.reviewAgain;
        return e instanceof ApiError && e.status === 0 ? t.browserOffline : t.errGeneric;
      }
    },
  };

  // --- privacy actions
  const privacyActions = {
    onGetLink: () => api.resumeLink(),
    async onDownload() {
      const body = await api.exportThread();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([body], { type: "application/json" }));
      a.download = "chat.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    },
    async onDelete() {
      await api.deleteThread();
      abortRef.current?.abort();
      clearStored(); stored.current = {}; tokenRef.current = undefined; setHasThread(false);
      setBusy(false); setStatus("");
      setMsgs([{ id: "intro", role: "assistant", text: cfg?.greeting || t.intro(cfg?.name ?? ""), complete: true }, { id: "deleted", role: "assistant", text: t.deleted, complete: true }]);
    },
  };

  // --- render
  if (phase === "loading") {
    return (
      <div class={`app ${embedded ? "embedded" : ""}`}>
        <main class="panel skel" role="status">
          <span class="sr">{t.loading}</span>
          <div class="head" aria-hidden="true">
            <div class="avatar" />
            <div class="who"><span class="bar" style={{ width: "45%" }} /><span class="bar" style={{ width: "70%" }} /></div>
          </div>
          <div class="scroll" aria-hidden="true">
            <div class="row"><div class="bubble" /></div>
            <div class="row visitor"><div class="bubble" /></div>
          </div>
        </main>
      </div>
    );
  }
  if (phase === "blocked") {
    return (
      <main class="shell"><div class="card center">
        <p>{t.notEnabled}</p>
        <p><a href={`${location.origin}/`} target="_blank" rel="noopener">{t.openPage}</a></p>
      </div></main>
    );
  }
  if (cfgFailed || !cfg) {
    return (
      <main class="shell"><div class="card center">
        <p role="alert">{t.loadFailed}</p>
        <button type="button" class="btn primary" onClick={() => location.reload()}>{t.retry}</button>
      </div></main>
    );
  }

  const pair = siteTheme ? { bg: siteTheme.accent, fg: siteTheme.onAccent } : accentPair(accentOverride ?? cfg.accent);
  const offline = cfg.paused || !cfg.available || unavailable;
  const lastIdx = msgs.length - 1;
  const hasVisitorMsg = msgs.some((m) => m.role === "visitor");
  const showStarters = !hasVisitorMsg && !hasThread && !offline;

  return (
    <div class={`app ${embedded ? "embedded" : ""}`} style={{ "--accent": pair.bg, "--on-accent": pair.fg } as never}>
      <a class="skip" href="#composer">{t.skip}</a>
      <main class="panel" id="main">
        <header class="head">
          <Avatar name={cfg.name} url={cfg.photoUrl} />
          <div class="who">
            <h1>{cfg.name}</h1>
            <p class="role">{cfg.role}</p>
            <p class="status"><span class="dot" aria-hidden="true" data-on={!offline} />{offline ? "Currently unavailable" : cfg.status}</p>
            <p class="ai"><span class="chip-ai">AI</span> {t.aiDisclosure(cfg.name)}</p>
          </div>
          {embedded && params.embed === "bubble" && (
            <button type="button" class="icon" aria-label="Close chat" onClick={() => bridge.current?.post({ type: "close" })}>
              {/* Phosphor "X", inlined to keep the widget small. */}
              <svg viewBox="0 0 256 256" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M205.66,194.34a8,8,0,0,1-11.32,11.32L128,139.31,61.66,205.66a8,8,0,0,1-11.32-11.32L116.69,128,50.34,61.66A8,8,0,0,1,61.66,50.34L128,116.69l66.34-66.35a8,8,0,0,1,11.32,11.32L139.31,128Z" /></svg>
            </button>
          )}
        </header>

        <div class="scroll" ref={logRef} onScroll={onScroll} role="log" aria-live="off" aria-label="Conversation" tabIndex={0}>
          {msgs.map((m, i) => (
            <MsgRow key={m.id} m={m} ownerName={cfg.name} ctx={ctx} last={i === lastIdx} />
          ))}
          {status === "thinking" && <p class="statusline" role="status">{t.thinking}</p>}
          {status === "reconnecting" && <p class="statusline" role="status">{t.reconnecting}</p>}
          {status === "failed" && (
            <p class="statusline err" role="alert">{t.connectionFailed}{" "}
              <button type="button" class="link" onClick={() => void recover()}>{t.retry}</button></p>
          )}
          {showStarters && (
            <div class="starters" role="group" aria-label="Suggested questions">
              {cfg.starters.slice(0, 3).map((s) => <button type="button" class="chip" key={s} onClick={() => void send(s)}>{s}</button>)}
            </div>
          )}
          {offline && cfg.requests !== false && <LeaveNote name={cfg.name} onSubmit={leaveNote(api)} />}
        </div>
        {showJump && <button type="button" class="jump" onClick={jump}>{t.jump}</button>}

        <div class="sr live" role="status" aria-live="polite" aria-atomic="false">
          {live.map((s, i) => <p key={i}>{s}</p>)}
        </div>

        {!offline && (
          <form class="composer" onSubmit={(e) => { e.preventDefault(); void send(text); }}>
            {!hasVisitorMsg && !hasThread && <p class="notice">{cfg.processorNotice}</p>}
            <div class="crow">
              <label class="sr" for="composer">{t.composerLabel}</label>
              <textarea id="composer" ref={inputRef} rows={1} value={text} placeholder={t.placeholder} maxLength={2000}
                enterkeyhint="send" autocomplete="off"
                onInput={(e) => { const el = e.target as HTMLTextAreaElement; setText(el.value); el.style.height = "auto"; el.style.height = Math.min(el.scrollHeight + el.offsetHeight - el.clientHeight, 6 * 24 + 24) + "px"; }}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); void send(text); } }} />
              <button type="submit" class="btn primary send" disabled={busy || !text.trim()}>{t.send}</button>
            </div>
          </form>
        )}
        <footer class="foot">
          <span>{t.footerAi}</span>
          <button type="button" class="link" onClick={() => setPrivacy(true)} aria-haspopup="dialog">{t.privacyLink}</button>
        </footer>
      </main>
      {privacy && (
        <PrivacyDialog retentionDays={cfg.retentionDays} notice={cfg.processorNotice} hasThread={hasThread}
          onClose={() => setPrivacy(false)} {...privacyActions} />
      )}
    </div>
  );
}

function leaveNote(api: Api) {
  return async (v: { name: string; email: string; need: string }) => {
    try { await api.leaveNote(v); return "ok" as const; } catch (e) {
      return e instanceof ApiError && e.status === 0 ? ("offline" as const) : ("error" as const);
    }
  };
}

function Avatar({ name, url }: { name: string; url?: string }) {
  const [bad, setBad] = useState(false);
  if (url && !bad && /^https:\/\//.test(url)) return <img class="avatar" src={url} alt="" width={56} height={56} onError={() => setBad(true)} />;
  return <div class="avatar init" aria-hidden="true">{initials(name)}</div>;
}

function MsgRow({ m, ownerName, ctx, last }: { m: Msg; ownerName: string; ctx: CardCtx; last: boolean }) {
  const who = m.role === "visitor" ? t.you : m.role === "owner" ? t.ownerLabel(ownerName) : t.assistantLabel;
  return (
    <div class={`row ${m.role}`}>
      {(m.text || !m.card) && (
        <div class="bubble">
          <span class="who-label">{who}</span>
          {m.text.split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}
        </div>
      )}
      {m.card && <CardView card={m.card} ctx={ctx} />}
      {!m.complete && last && <span class="sr">…</span>}
    </div>
  );
}
