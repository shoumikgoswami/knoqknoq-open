import { useState } from "preact/hooks";
import { t } from "./strings";

export function LeaveNote({ name, onSubmit }: {
  name: string;
  onSubmit: (v: { name: string; email: string; need: string }) => Promise<"ok" | "offline" | "error">;
}) {
  const [v, setV] = useState({ name: "", email: "", need: "" });
  const [state, setState] = useState<"idle" | "busy" | "ok" | "offline" | "error">("idle");
  const [err, setErr] = useState<Record<string, string>>({});
  const set = (k: keyof typeof v) => (e: Event) => setV({ ...v, [k]: (e.target as HTMLInputElement).value });

  async function submit(ev: Event) {
    ev.preventDefault();
    if (state === "busy" || state === "ok") return;
    const e: Record<string, string> = {};
    if (!v.name.trim()) e.name = t.required;
    if (!v.email.trim()) e.email = t.required;
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email.trim())) e.email = t.badEmail;
    if (!v.need.trim()) e.need = t.required;
    else if (v.need.trim().length < 3) e.need = t.needShort;
    setErr(e);
    const first = Object.keys(e)[0];
    if (first) { document.getElementById(`ln-${first}`)?.focus(); return; }
    if (typeof navigator !== "undefined" && navigator.onLine === false) { setState("offline"); return; }
    setState("busy");
    setState(await onSubmit({ name: v.name.trim(), email: v.email.trim(), need: v.need.trim() }));
  }

  if (state === "ok") return <section class="card" role="status"><p>{t.noteSent}</p></section>;
  return (
    <form class="card note" onSubmit={submit} noValidate aria-labelledby="ln-title">
      <h2 id="ln-title" class="h3">{t.offlineTitle(name)}</h2>
      {(["name", "email", "need"] as const).map((k) => (
        <div class="field" key={k}>
          <label for={`ln-${k}`}>{k === "name" ? t.name : k === "email" ? t.email : t.need}</label>
          {k === "need"
            ? <textarea id="ln-need" rows={3} maxLength={1000} value={v.need} onInput={set("need")} aria-invalid={!!err.need} aria-describedby={err.need ? "ln-need-e" : undefined} />
            : <input id={`ln-${k}`} type={k === "email" ? "email" : "text"} autocomplete={k} value={v[k]} onInput={set(k)} aria-invalid={!!err[k]} aria-describedby={err[k] ? `ln-${k}-e` : undefined} />}
          {err[k] && <p class="err" id={`ln-${k}-e`}><span aria-hidden="true">! </span>{err[k]}</p>}
        </div>
      ))}
      {state === "offline" && <p class="err" role="alert"><span aria-hidden="true">! </span>{t.browserOffline}</p>}
      {state === "error" && <p class="err" role="alert"><span aria-hidden="true">! </span>{t.noteFailed}</p>}
      <button type="submit" class="btn primary" disabled={state === "busy"} aria-busy={state === "busy"}>
        {state === "offline" || state === "error" ? t.retry : t.submitNote}
      </button>
    </form>
  );
}
