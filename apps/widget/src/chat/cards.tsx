import { useState } from "preact/hooks";
import type { Brief, Card, Review, Slot } from "../contract";
import { formatLong, formatSlot, isHttps, timezones } from "./format";
import { t } from "./strings";

export interface CardCtx {
  ownerName: string;
  bookCall(): void;
  discuss(projectName: string): void;
  /** Opens the request form. Without a slot the visitor describes a preferred window in the need field. */
  pickSlot(slot: Slot | undefined, durationMinutes: number): void;
  changeTimezone(tz: string, durationMinutes: number): void;
  changeTime(): void;
  /** Returns what will be shared and with whom, or a message saying why not. */
  reviewRequest(brief: Brief): Promise<Review | string>;
  submitRequest(brief: Brief, reviewToken: string, slot?: Slot): Promise<string | null>;
  identity: { name?: string; email?: string };
  timezone: string;
}

export function CardView({ card, ctx }: { card: Card; ctx: CardCtx }) {
  switch (card.kind) {
    case "service":
      return (
        <section class="card" aria-label={card.title}>
          <h3>{card.title}</h3>
          {card.price && <p class="price">{card.price}</p>}
          {card.description && <p>{card.description}</p>}
          {card.quotePolicy && <p class="muted">{card.quotePolicy}</p>}
          <button type="button" class="btn primary" onClick={ctx.bookCall}>{t.bookCall}</button>
        </section>
      );
    case "project":
      return (
        <section class="card" aria-label={card.name}>
          <h3>{card.name}</h3>
          <p>{card.outcome}</p>
          {isHttps(card.sourceUrl) && (
            <p><a href={card.sourceUrl} target="_blank" rel="noopener noreferrer">{card.sourceLabel ?? "Source"}<span class="sr"> (opens in a new tab)</span></a></p>
          )}
          <button type="button" class="btn secondary" onClick={() => ctx.discuss(card.name)}>{t.discuss}</button>
        </section>
      );
    case "link":
      return (
        <section class="card" aria-label={card.title}>
          <h3>{card.title}</h3>
          {isHttps(card.url) && <p><a class="btn secondary" href={card.url} target="_blank" rel="noopener noreferrer">Open link<span class="sr"> (opens in a new tab)</span></a></p>}
        </section>
      );
    case "slots":
      return <SlotsCard card={card} ctx={ctx} />;
    case "request_form":
      return <RequestForm card={card} ctx={ctx} />;
    case "outcome":
      return <OutcomeCard card={card} ctx={ctx} />;
  }
}

function SlotsCard({ card, ctx }: { card: Extract<Card, { kind: "slots" }>; ctx: CardCtx }) {
  const [picked, setPicked] = useState<string | null>(null);
  const tz = card.timezone;
  return (
    <section class="card" aria-label="Pick a time">
      <h3>Pick a time</h3>
      <p class="muted">{card.durationMinutes} minute call, times in {tz.replace(/_/g, " ")}</p>
      {card.slots.length === 0 ? (
        <>
          <p>{t.noSlots}</p>
          <button type="button" class="btn primary" onClick={() => ctx.pickSlot(undefined, card.durationMinutes)}>{t.requestNoSlot}</button>
        </>
      ) : (
        <ul class="slots">
          {card.slots.slice(0, 5).map((s) => (
            <li key={s.start}>
              <button type="button" class="btn secondary slot" aria-pressed={picked === s.start}
                onClick={() => { setPicked(s.start); ctx.pickSlot(s, card.durationMinutes); }}>
                {formatSlot(s.start, tz)}
              </button>
            </li>
          ))}
        </ul>
      )}
      <label class="inline-field">
        <span>{t.changeTz}</span>
        <select value={tz} onChange={(e) => ctx.changeTimezone((e.target as HTMLSelectElement).value, card.durationMinutes)}>
          {timezones(tz).map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
        </select>
      </label>
    </section>
  );
}

type Draft = { kind: Brief["kind"]; name: string; email: string; need: string; count: string; unit: string; budget: string; timing: string; questions: string };

/** A starting choice only. The visitor sees it and can change it before anything is shared. */
const kindFrom = (need: string): Brief["kind"] =>
  /quote|price|estimate/i.test(need) ? "quote" : /proposal/i.test(need) ? "proposal" : /meet|call|chat|talk/i.test(need) ? "meeting" : "enquiry";

function RequestForm({ card, ctx }: { card: Extract<Card, { kind: "request_form" }>; ctx: CardCtx }) {
  const [v, setV] = useState<Draft>({
    kind: card.purpose ?? (card.slot ? "meeting" : card.prefill?.kind ?? kindFrom(card.prefill?.need ?? "")),
    name: card.prefill?.name ?? ctx.identity.name ?? "",
    email: card.prefill?.email ?? ctx.identity.email ?? "",
    // A cancellation or move needs no explanation, so there is always something to send.
    need: card.prefill?.need ?? (card.purpose === "cancel" ? "Please cancel my meeting." : card.purpose === "reschedule" ? "Please move my meeting." : ""),
    count: "", unit: "",
    budget: card.prefill?.budget ?? "",
    timing: card.prefill?.timing ?? "",
    questions: "",
  });
  const [err, setErr] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  // Editing throws the review away, so what is shared is always what was last checked.
  const [review, setReview] = useState<{ brief: Brief; info: Review } | null>(null);
  const [sent, setSent] = useState(false);
  const [fail, setFail] = useState<string | null>(null);
  // Meetings and quotes ask for more; the other forms stay short.
  const purpose = card.purpose;
  const full = !purpose || purpose === "lead";
  // Browser autofill changes several fields before the next render, so build on the latest values.
  const set = (k: keyof Draft) => (e: Event) => {
    const value = (e.target as HTMLInputElement).value;
    setV((prev) => ({ ...prev, [k]: value }));
  };
  const questions = () => v.questions.split("\n").map((q) => q.trim()).filter(Boolean);

  function validate(): Record<string, string> {
    const e: Record<string, string> = {};
    if (!v.name.trim()) e.name = t.required;
    if (!v.email.trim()) e.email = t.required;
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email.trim())) e.email = t.badEmail;
    if (!v.need.trim()) e.need = t.required;
    else if (v.need.trim().length < 3) e.need = t.needShort;
    if (v.count.trim() && !/^[1-9]\d{0,8}$/.test(v.count.trim())) e.count = t.wholeNumber;
    if (questions().length > 5 || questions().some((q) => q.length > 200)) e.questions = t.tooManyQuestions;
    return e;
  }

  const brief = (): Brief => ({
    kind: v.kind, name: v.name.trim(), email: v.email.trim(), company: card.prefill?.company || undefined, need: v.need.trim(),
    audience: v.count.trim() ? { count: Number(v.count.trim()), unit: v.unit.trim() || "people" } : undefined,
    budget: v.budget.trim() || undefined, timing: (!card.slot && v.timing.trim()) || undefined,
    questions: questions(), slot: card.slot?.start,
  });

  async function check(ev: Event) {
    ev.preventDefault();
    if (busy) return;
    const e = validate();
    setErr(e);
    const first = Object.keys(e)[0];
    if (first) { (document.getElementById(`rf-${first}`) as HTMLElement | null)?.focus(); return; }
    setBusy(true);
    setFail(null);
    const b = brief();
    const out = await ctx.reviewRequest(b);
    setBusy(false);
    if (typeof out === "string") setFail(out); else setReview({ brief: b, info: out });
  }

  async function share() {
    if (busy || !review) return;
    setBusy(true);
    setFail(null);
    const problem = await ctx.submitRequest(review.brief, review.info.reviewToken, card.slot);
    setBusy(false);
    if (!problem) return setSent(true);
    setFail(problem);
    if (problem === t.reviewAgain) setReview(null);
  }

  const rows = (b: Brief): [string, string][] => ([
    [t.kind, t.kinds[b.kind]], [t.name, b.name], [t.email, b.email], [t.need, b.need],
    [t.audienceCount, b.audience ? `${b.audience.count} ${b.audience.unit}` : ""], [t.budget, b.budget ?? ""],
    [t.timing, b.slot ? formatLong(b.slot, ctx.timezone) : (b.timing ?? "")], [t.questions, b.questions.join("\n")],
  ] as [string, string][]).filter(([, value]) => value).map(([label, value]) => [label.replace(/ \(.*\)$/, ""), value]);
  const list = (items: [string, string][]) => <dl>{items.map(([label, value]) => <><dt>{label}</dt><dd>{value}</dd></>)}</dl>;
  const failure = fail && <p class="err" role="alert"><span aria-hidden="true">! </span>{fail}</p>;

  if (review) {
    if (sent) return <section class="card sent" aria-label={t.sentTitle}><h3>{t.sentTitle}</h3>{list(rows(review.brief))}</section>;
    return (
      <section class="card sent" aria-label={t.reviewTitle}>
        <h3>{t.reviewTitle}</h3>
        {list(rows(review.brief))}
        {list([[t.goesTo, review.info.recipient], [t.why, review.info.purpose], [t.kept, review.info.retention]])}
        {failure}
        <button type="button" class="btn primary" disabled={busy} aria-busy={busy} onClick={() => void share()}>{t.share(ctx.ownerName.split(" ")[0]!)}</button>
        <button type="button" class="btn secondary" disabled={busy} onClick={() => { setReview(null); setFail(null); }}>{t.edit}</button>
      </section>
    );
  }

  const field = (k: Exclude<keyof Draft, "kind">, label: string, type = "text", autoc?: string) => (
    <div class="field">
      <label for={`rf-${k}`}>{label}</label>
      {k === "need" || k === "questions"
        ? <textarea id={`rf-${k}`} rows={k === "need" ? 3 : 2} maxLength={1000} value={v[k]} onInput={set(k)} aria-invalid={!!err[k]} aria-describedby={err[k] ? `rf-${k}-e` : undefined} />
        : <input id={`rf-${k}`} type={type} inputMode={k === "count" ? "numeric" : undefined} autocomplete={autoc} value={v[k]} onInput={set(k)} aria-invalid={!!err[k]} aria-describedby={err[k] ? `rf-${k}-e` : undefined} />}
      {err[k] && <p class="err" id={`rf-${k}-e`}><span aria-hidden="true">! </span>{err[k]}</p>}
    </div>
  );

  return (
    <form class="card" onSubmit={check} noValidate aria-label="Request details">
      <h3>{purpose ? t.forms[purpose].title : "Your details"}</h3>
      {card.slot && (
        <p class="summary">
          <strong>{formatLong(card.slot.start, ctx.timezone)}</strong>
          {" "}<button type="button" class="link" onClick={ctx.changeTime}>{t.changeTime}</button>
        </p>
      )}
      {!purpose && (
        <div class="field">
          <label for="rf-kind">{t.kind}</label>
          <select id="rf-kind" value={v.kind} onChange={set("kind")}>
            {(["enquiry", "quote", "proposal", "meeting"] as const).map((k) => <option value={k} key={k}>{t.kinds[k]}</option>)}
          </select>
        </div>
      )}
      <div class="pair">
        {field("name", t.name, "text", "name")}
        {field("email", t.email, "email", "email")}
      </div>
      {field("need", purpose ? t.forms[purpose].need : t.need)}
      {!purpose && (
        <div class="pair">
          {field("count", t.audienceCount)}
          {field("unit", t.audienceUnit)}
        </div>
      )}
      {full && field("budget", t.budget)}
      {!card.slot && (full || purpose === "reschedule") && field("timing", t.timing)}
      {!purpose && field("questions", t.questions)}
      <p class="muted">{card.dataNotice}</p>
      {failure}
      <button type="submit" class="btn primary" disabled={busy} aria-busy={busy}>{t.review}</button>
    </form>
  );
}

function OutcomeCard({ card, ctx }: { card: Extract<Card, { kind: "outcome" }>; ctx: CardCtx }) {
  const title = { pending: t.pendingTitle, confirmed: t.confirmedTitle, suggested: t.suggestedTitle, declined: t.declinedTitle }[card.status];
  return (
    <section class={`card outcome ${card.status}`} aria-label={title}>
      <h3><span class="badge">{title}</span></h3>
      <p>{card.message}</p>
      {card.status === "confirmed" && card.start && (
        <p><strong>{formatLong(card.start, ctx.timezone)}</strong>{card.durationMinutes ? `, ${card.durationMinutes} minutes` : ""}
          {card.invitation ? <><br /><span class="muted">{card.invitation}</span></> : null}</p>
      )}
      {card.status === "suggested" && card.suggested && (
        <ul class="slots">
          {card.suggested.map((s) => (
            <li key={s.start}><button type="button" class="btn secondary slot" onClick={() => ctx.pickSlot(s, card.durationMinutes ?? 30)}>{formatSlot(s.start, ctx.timezone)}</button></li>
          ))}
        </ul>
      )}
    </section>
  );
}
