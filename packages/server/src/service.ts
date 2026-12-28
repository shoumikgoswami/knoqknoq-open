import {
  RequestSchema, buildConciergePrompt, relevantPassages, fencePassage, canAutoBook, compileRule, decryptText, defaultGreeting, deriveThreadKey,
  dueFollowUp, encryptText, evaluateRequest, generateSlots, newToken, readBack, sha256Hex, slotStillFree,
  starterPrompts, transition, wrapVisitorText, SCHEDULE, TOOL_DEFS, PUBLIC_TOOLS,
  type ApprovalEvent, type Policy, type SubmitRequest, suggestKind } from "@knoqknoq/core";
import { ProviderError, guard, type ChatMessage } from "@knoqknoq/gateway";
import { signAction } from "./actions";
import { actionSettings, recordQuestion } from "./assistant";
import { currentPolicy, knowledgeChangedAt, visitorKnowledge } from "./policy";
import { takeAnswer } from "./usage";
import { localParts } from "./stores";
import type {
  AgentGate, Calendar, Contact, Notifier, OwnerData, Ports, RequestRecord, StoredMessage, ThreadMeta, ThreadStore,
} from "./ports";
import { hasCalendar } from "./ports";

export interface Ctx {
  ports: Ports; gate: AgentGate; owner: OwnerData; calendar: Calendar; notifier: Notifier;
  threads: (id: string) => ThreadStore;
}
const NO_CALENDAR: Calendar = { connected: async () => false, freeBusy: async () => [], createEvent: async () => ({ ok: false, reason: "error" }), cancelEvent: async () => false };

export const makeCtx = (ports: Ports, gate: AgentGate): Ctx => ({
  ports, gate, owner: ports.owner(gate.agentId), calendar: hasCalendar(ports) ? ports.calendar(gate.agentId) : NO_CALENDAR,
  notifier: ports.notifier(gate.agentId), threads: ports.threads(gate.agentId),
});

export type Card =
  | { kind: "slots"; timezone: string; durationMinutes: number; slots: { start: string; end: string }[] }
  | { kind: "link"; title: string; url: string }
  | { kind: "request_form"; purpose?: "message" | "lead" | "reschedule" | "cancel"; dataNotice: string; slot?: { start: string; end: string }; prefill?: { kind?: ReturnType<typeof suggestKind>; name?: string; email?: string; company?: string; need?: string; budget?: string; timing?: string } }
  // Matches apps/widget/src/contract.ts. "confirmed" is only ever sent after a calendar event exists.
  | { kind: "outcome"; status: "pending" | "confirmed" | "suggested" | "declined"; ownerName: string; message: string; start?: string; durationMinutes?: number }
  | { kind: "service"; title: string; price?: string; description?: string; quotePolicy?: string }
  | { kind: "project"; name: string; outcome: string; sourceUrl?: string };
export type SseEvent =
  | { event: "thread"; data: { threadId: string; deviceToken: string } }
  | { event: "delta"; data: { id: string; text: string; from?: "assistant" | "owner" } }
  | { event: "card"; data: { id: string; card: Card } }
  | { event: "done"; data: { id: string } }
  | { event: "error"; data: { code: string; message: string } };

const DAY = 86_400_000;

/** Why a public conversation may not run. Fail closed. */
export function unavailableReason(g: AgentGate, now: number): "paused" | "unavailable" | null {
  if (g.status === "paused") return "paused";
  if (g.status !== "live" || !g.entitlementActive || !g.providerHealthy || !g.hostnameVerified) return "unavailable";
  if (g.entitlementUntil !== undefined && g.entitlementUntil < now) return "unavailable";
  return null;
}

// ---------- policy helpers ----------
async function activePolicies(ctx: Ctx): Promise<Policy[]> {
  return (await ctx.owner.rules()).filter((r) => r.active && r.policy.kind !== "unenforceable").map((r) => r.policy);
}
const ownerLocalFn = (tz: string) => (v: string | number) => localParts(typeof v === "string" ? Date.parse(v) : v, tz);

// ---------- thread plumbing ----------
async function threadKey(ctx: Ctx, meta: ThreadMeta) {
  return deriveThreadKey(ctx.ports.secrets.threadKek, meta.threadId, meta.keyId);
}
async function seal(ctx: Ctx, meta: ThreadMeta, body: { content: string; card?: Card }) {
  return encryptText(await threadKey(ctx, meta), JSON.stringify(body));
}
async function appendMessage(ctx: Ctx, meta: ThreadMeta, role: StoredMessage["role"], body: { content: string; card?: Card }) {
  const m: StoredMessage = { id: ctx.ports.id("m"), role, enc: await seal(ctx, meta, body), at: ctx.ports.now() };
  await ctx.threads(meta.threadId).append(meta.threadId, m);
  await ctx.threads(meta.threadId).setMeta(meta.threadId, { lastMessageAt: m.at });
  return m;
}
async function readMessages(ctx: Ctx, meta: ThreadMeta) {
  const key = await threadKey(ctx, meta);
  const out: { id: string; role: StoredMessage["role"]; at: number; content: string; card?: Card }[] = [];
  for (const m of await ctx.threads(meta.threadId).list(meta.threadId)) {
    try { out.push({ id: m.id, role: m.role, at: m.at, ...(JSON.parse(await decryptText(key, m.enc))) }); } catch { /* undecryptable after key rotation: skip */ }
  }
  return out;
}

export type OpenResult =
  | { ok: true; meta: ThreadMeta; deviceToken?: string }
  | { ok: false; code: "FORBIDDEN" };

/** Unknown thread and wrong token look the same, so ids cannot be probed. */
export async function openThread(ctx: Ctx, threadId?: string, deviceToken?: string): Promise<OpenResult> {
  if (threadId) {
    const meta = await ctx.threads(threadId).getMeta(threadId);
    const hash = deviceToken ? await sha256Hex(deviceToken) : "";
    if (!meta || meta.agentId !== ctx.gate.agentId || !hash || !meta.deviceTokenHashes.includes(hash)) return { ok: false, code: "FORBIDDEN" };
    return { ok: true, meta, deviceToken };
  }
  if (deviceToken) {
    // Thread calls carry only the device token; resolve the thread from its hash.
    const hash = await sha256Hex(deviceToken);
    const id = await ctx.owner.getDevice(hash);
    const meta = id ? await ctx.threads(id).getMeta(id) : undefined;
    if (!meta || meta.agentId !== ctx.gate.agentId || !meta.deviceTokenHashes.includes(hash)) return { ok: false, code: "FORBIDDEN" };
    return { ok: true, meta, deviceToken };
  }
  const id = ctx.ports.id("t");
  const token = newToken();
  const now = ctx.ports.now();
  const meta: ThreadMeta = {
    threadId: id, agentId: ctx.gate.agentId, deviceTokenHashes: [await sha256Hex(token)], keyId: "k1",
    createdAt: now, lastMessageAt: now, resumeHashes: [],
  };
  await ctx.threads(id).create(meta);
  await ctx.owner.addThread(id, now);
  await ctx.owner.putDevice(meta.deviceTokenHashes[0]!, id);
  return { ok: true, meta, deviceToken: token };
}

// ---------- embed config ----------
export async function embedConfig(ctx: Ctx) {
  const [{ facts, policy }, settings, persona, appearance] = await Promise.all([visitorKnowledge(ctx.owner), ctx.owner.settings(), ctx.owner.persona(), ctx.owner.section<{ accent?: string }>("appearance")]);
  const requests = policy.capabilities.requests === "ask";
  const reason = unavailableReason(ctx.gate, ctx.ports.now());
  return {
    name: ctx.gate.ownerName, role: ctx.gate.role ?? "", photoUrl: ctx.gate.photoUrl, status: settings.statusLine,
    accent: appearance?.accent ?? ctx.gate.accent,
    ...(ctx.gate.siteTheme ? { theme: ctx.gate.siteTheme } : {}),
    greeting: defaultGreeting({ ownerName: ctx.gate.ownerName, ...persona }, { requests }),
    starters: starterPrompts(facts, { requests }), requests, allowedOrigins: ctx.gate.allowedOrigins,
    processorNotice: ctx.gate.providerKind === "hosted"
      ? `Replies are written by an AI model that ${ctx.gate.ownerName} chose. Its provider's data terms apply.`
      : "Replies are written by an AI assistant run by the site owner. The owner's own setup may keep logs.",
    retentionDays: settings.retentionDays, paused: reason === "paused", available: reason === null,
  };
}

// ---------- availability ----------
export async function availability(ctx: Ctx, tz: string, durationMinutes?: number) {
  const [settings, policies] = await Promise.all([ctx.owner.settings(), activePolicies(ctx)]);
  const now = ctx.ports.now();
  const length = durationMinutes ?? settings.meetingLengthMin;
  if (!(await ctx.calendar.connected())) return { timezone: tz, durationMinutes: length, slots: [] as { start: string; end: string }[], reason: "no_calendar" as const };
  const busy = await ctx.calendar.freeBusy(now, now + 14 * DAY).catch(() => null);
  if (!busy) return { timezone: tz, durationMinutes: length, slots: [] as { start: string; end: string }[], reason: "no_calendar" as const };
  const slots = generateSlots({
    now, busy, policies, ownerLocal: ownerLocalFn(settings.timezone) as any, defaultLengthMin: length,
    countsByDay: await ctx.owner.countsByDay(),
  });
  return { timezone: tz, durationMinutes: length, slots, reason: slots.length ? undefined : ("none_open" as const) };
}

// ---------- request submission ----------
export interface SubmitOutcome {
  requestId?: string;
  status: "pending" | "declined" | "needs_info" | "slot_unavailable";
  message: string;
}

export async function submitRequest(
  ctx: Ctx, threadId: string, args: Omit<SubmitRequest, "thread_id">, source: RequestRecord["source"],
  shared: Pick<RequestRecord, "kind" | "audience" | "questions" | "consent"> = {},
): Promise<SubmitOutcome> {
  const parsed = RequestSchema.safeParse({ ...args, thread_id: threadId });
  if (!parsed.success) return { status: "needs_info", message: "I need your name, a way to reach you, and what you would like to discuss." };
  const req = parsed.data;
  const now = ctx.ports.now();
  const [settings, policies, sharing] = await Promise.all([ctx.owner.settings(), activePolicies(ctx), currentPolicy(ctx.owner)]);
  const ownerFirst = ctx.gate.ownerName.split(" ")[0]!;

  const kind = shared.kind;
  const changing = kind === "reschedule" || kind === "cancel";
  let changeOf: RequestRecord | undefined;
  if (changing) {
    // This conversation's booking first; otherwise one under the same email. The owner decides either way.
    const booked = [];
    for (const r of await ctx.owner.listRequests()) if (isBooked(r, now)) booked.push({ r, email: (await ctx.owner.getContact(r.contactId))?.email.toLowerCase() });
    changeOf = (booked.find((b) => b.r.threadId === threadId) ?? booked.find((b) => b.email === req.visitor.contact.toLowerCase()))?.r;
  }
  // The owner reads this on their phone, so it says up front what is being asked.
  const note = !changing ? "" : !changeOf ? " (no booked meeting found)" : changeOf.threadId === threadId ? ` (meeting ${changeOf.acceptedSlot})` : ` (meeting ${changeOf.acceptedSlot}, asked from another chat)`;
  const label = { message: "Message: ", lead: "Lead: ", reschedule: `Reschedule${note}: `, cancel: `Cancel${note}: ` }[kind as string] ?? "";
  req.need = `${label}${req.need}`.slice(0, 1000);

  const dup = await ctx.owner.findRequestByThread(threadId, req.need);
  if (dup) return { requestId: dup.id, status: dup.status === "declined" ? "declined" : "pending", message: `${ownerFirst} already has this request.` };

  // Without a calendar the visitor gives preferred times in words; exact slots are not accepted.
  const wanted = hasCalendar(ctx.ports) ? req.proposed_slots : [];
  // Slot validity: future, and still open when a calendar is connected.
  let slots = wanted.filter((s) => Date.parse(s) > now + 30 * 60_000);
  if (slots.length && (await ctx.calendar.connected())) {
    const busy = await ctx.calendar.freeBusy(now, now + 14 * DAY).catch(() => null);
    // Unreadable now: keep the time and check it again at approval.
    if (busy) slots = slots.filter((s) => slotStillFree(s, settings.meetingLengthMin, busy));
  }
  if (wanted.length && !slots.length) {
    return { status: "slot_unavailable", message: "That time is no longer open. Please choose another." };
  }

  // Booking rules are about new work and new meetings, not messages or changes to a meeting already agreed.
  const applies = kind === "message" || changing ? [] : policies;
  const decision = evaluateRequest(applies, { ...req, proposed_slots: slots }, {
    ownerLocal: ownerLocalFn(settings.timezone) as any, countsByDay: await ctx.owner.countsByDay(),
  });
  if (decision.action === "ask_visitor") return { status: "needs_info", message: decision.reason };

  const existing = await ctx.owner.findContactByEmail(req.visitor.contact);
  const contact: Contact = existing ?? {
    id: ctx.ports.id("c"), name: req.visitor.name, email: req.visitor.contact, company: req.visitor.company,
    firstChannel: source, firstSeen: now,
  };
  if (!existing) await ctx.owner.putContact(contact);

  const declinedByRule = decision.action === "decline_politely";
  const rec: RequestRecord = {
    id: ctx.ports.id("r"), threadId, contactId: contact.id, need: req.need, budget: req.budget, timing: req.timing,
    proposedSlots: slots, source, status: declinedByRule ? "declined" : "pending", revision: 1,
    decidedBy: declinedByRule ? "rule" : undefined, ruleApplied: decision.rule, ruleReason: decision.reason,
    createdAt: now, decidedAt: declinedByRule ? now : undefined, reminded: { owner: false, visitor: false, nudge: false },
    lengthMin: settings.meetingLengthMin,
    ...shared,
    ...(changeOf ? { changeOf: changeOf.id } : {}),
  };
  await ctx.owner.putRequest(rec);
  await ctx.owner.log({ actor: "assistant", action: declinedByRule ? "declined_by_rule" : "request_filed", channel: source, tool: "submit_request", rule: decision.rule, result: rec.status, detail: rec.id });

  if (declinedByRule) {
    void ctx.notifier.emailVisitor({ to: contact.email, kind: "declined", request: rec });
    return { requestId: rec.id, status: "declined", message: `Thanks for asking. ${ownerFirst} is not able to take this one on.` };
  }

  // Auto-book only with every gate satisfied. An anonymous visitor is never a verified contact.
  const verified = !!existing && (await ctx.owner.listRequests()).some((r) => r.contactId === contact.id && r.status === "handled");
  if (slots[0] && !changing && canAutoBook(policies, decision, { ownerEnabled: settings.autoBook, verifiedContact: verified, calendarActive: await ctx.calendar.connected() })) {
    await decide(ctx, rec.id, { type: "approve", slot: slots[0] }, rec.revision, "rule");
    return { requestId: rec.id, status: "pending", message: `${ownerFirst} will confirm shortly.` };
  }

  const schedules = settings.followUps;
  if (schedules.ownerReminder) await ctx.owner.addSchedule({ kind: "owner_reminder", runAt: now + SCHEDULE.ownerReminder, requestId: rec.id });
  if (schedules.visitorUpdate) await ctx.owner.addSchedule({ kind: "visitor_update", runAt: now + SCHEDULE.visitorUpdate, requestId: rec.id });

  const notified = await notifyOwner(ctx, rec, contact, "new");
  if (!notified) await ctx.owner.log({ actor: "system", action: "notify_failed", channel: "owner", result: "pending", detail: rec.id });
  void ctx.notifier.emailVisitor({ to: contact.email, kind: "pending", request: rec });
  return { requestId: rec.id, status: "pending", message: `${ownerFirst} will review your request. We'll update you within 24 hours.` };
}

/** A meeting that is on the calendar and has not happened yet. */
const isBooked = (r: RequestRecord, now: number) =>
  r.status === "handled" && !!r.bookingEventId && !["manual", "cancelled"].includes(r.bookingEventId) && !!r.acceptedSlot && Date.parse(r.acceptedSlot) > now;

async function notifyOwner(ctx: Ctx, rec: RequestRecord, contact: Contact, kind: "new" | "reminder") {
  const exp = ctx.ports.now() + DAY; // an approval link is good for a day; after that the owner signs in
  const secret = ctx.ports.secrets.actionSigningKey;
  const slot = rec.proposedSlots[0] ?? "";
  return ctx.notifier.notifyOwner({
    request: rec, contact, kind,
    actions: {
      approve: await signAction(secret, rec.id, "approve", exp, slot),
      ...(hasCalendar(ctx.ports) ? { suggest: await signAction(secret, rec.id, "suggest", exp) } : {}),
      decline: await signAction(secret, rec.id, "decline", exp),
    },
  });
}

// ---------- owner decisions ----------
export type DecideResult =
  | { ok: true; request: RequestRecord; note?: string; alternatives?: { start: string; end: string }[] }
  | { ok: false; code: "NOT_FOUND" | "STALE_REVISION" | "ALREADY_DECIDED" | "INVALID"; request?: RequestRecord };

export async function decide(ctx: Ctx, requestId: string, ev: ApprovalEvent, expectedRevision?: number, by: "owner" | "rule" = "owner"): Promise<DecideResult> {
  const rec = await ctx.owner.getRequest(requestId);
  if (!rec) return { ok: false, code: "NOT_FOUND" };
  const rev = expectedRevision ?? rec.revision;
  const t = transition(rec, ev, rev, by);
  if (!t.ok) return { ok: false, code: t.code, request: rec };
  if (t.state === rec) return { ok: true, request: rec, note: "already applied" }; // replayed action

  const next: RequestRecord = { ...rec, ...t.state, decidedAt: ctx.ports.now() };
  if (!(await ctx.owner.casRequest(next, rev))) return { ok: false, code: "STALE_REVISION", request: await ctx.owner.getRequest(requestId) };
  await ctx.owner.log({ actor: by, action: ev.type, channel: "owner", result: next.status, rule: rec.ruleApplied, detail: rec.id });

  const contact = await findContact(ctx, rec);
  switch (t.sideEffect) {
    case "book": return bookSlot(ctx, next, contact);
    case "notify_decline": {
      await ctx.owner.cancelSchedulesFor(rec.id);
      await serverMessage(ctx, rec.threadId, `Thanks for asking. ${first(ctx)} is not able to take this one on.`, outcomeCard(ctx, "declined", "Request declined", "Thank you for your interest."));
      return { ok: true, request: await deliver(ctx, next, contact, "declined") };
    }
    case "notify_suggestion": {
      const text = ev.type === "suggest" ? ev.text : "";
      await ctx.owner.cancelSchedulesFor(rec.id);
      if (hasCalendar(ctx.ports) && (await ctx.owner.settings()).followUps.slotNudge) await ctx.owner.addSchedule({ kind: "slot_nudge", runAt: ctx.ports.now() + SCHEDULE.slotNudge, requestId: rec.id });
      await serverMessage(ctx, rec.threadId, `${first(ctx)} suggested another time: ${text}`, outcomeCard(ctx, "suggested", "New time suggested", text));
      if (contact) void ctx.notifier.emailVisitor({ to: contact.email, kind: "suggested", request: next, detail: text });
      return { ok: true, request: next };
    }
    default: return { ok: true, request: next };
  }
}

const first = (ctx: Ctx) => ctx.gate.ownerName.split(" ")[0]!;

/** Records whether the visitor was told, separately from what was decided. */
async function deliver(ctx: Ctx, rec: RequestRecord, contact: Contact | undefined, kind: "approved" | "confirmed" | "declined", detail?: string): Promise<RequestRecord> {
  const sent = contact ? await ctx.notifier.emailVisitor({ to: contact.email, kind, request: rec, ...(detail ? { detail } : {}) }).catch(() => false) : false;
  const next: RequestRecord = { ...rec, delivery: { status: sent ? "sent" : "failed", at: ctx.ports.now() } };
  await ctx.owner.putRequest(next);
  return next;
}
type OutcomeState = Extract<Card, { kind: "outcome" }>["status"] | "approved_manual";
const outcomeCard = (ctx: Ctx, state: OutcomeState, _title: string, detail: string, extra: { start?: string; durationMinutes?: number } = {}): Card => ({
  kind: "outcome",
  // Approved without a calendar event stays "pending" on screen: we never show Booked without an event.
  status: state === "approved_manual" ? "pending" : state,
  ownerName: first(ctx), message: detail, ...extra,
});
const findContact = (ctx: Ctx, rec: RequestRecord) => ctx.owner.getContact(rec.contactId);

async function serverMessage(ctx: Ctx, threadId: string, content: string, card?: Card) {
  const meta = await ctx.threads(threadId).getMeta(threadId);
  if (!meta) return; // thread deleted by the visitor: nothing to post
  await appendMessage(ctx, meta, "assistant", { content, card });
}

/** Takes a meeting off the calendar, and stops its reminders. */
async function cancelBooking(ctx: Ctx, id: string): Promise<boolean> {
  const old = await ctx.owner.getRequest(id);
  if (!old || !isBooked(old, ctx.ports.now())) return true; // already gone or already past
  if (!(await ctx.calendar.cancelEvent(old.bookingEventId!))) return false;
  await ctx.owner.putRequest({ ...old, bookingEventId: "cancelled" });
  await ctx.owner.cancelSchedulesFor(old.id);
  await ctx.owner.log({ actor: "owner", action: "booking_cancelled", channel: "owner", result: "ok", detail: old.id });
  return true;
}

/** Approval of something that needs no new calendar event: a message, a lead or a cancellation. */
async function settle(ctx: Ctx, rec: RequestRecord, contact: Contact | undefined): Promise<DecideResult> {
  if (rec.kind === "cancel" && rec.changeOf && !(await cancelBooking(ctx, rec.changeOf))) {
    const t = transition(rec, { type: "booking_failed", reason: "calendar_error" }, rec.revision);
    const back = t.ok ? { ...rec, ...t.state } : rec;
    await ctx.owner.casRequest(back, rec.revision);
    return { ok: true, request: back, note: "The meeting could not be removed from the calendar. Nothing was cancelled." };
  }
  const t = transition(rec, { type: "booked", eventId: "manual" }, rec.revision);
  if (!t.ok) return { ok: false, code: "INVALID", request: rec };
  const done: RequestRecord = { ...rec, ...t.state };
  await ctx.owner.casRequest(done, rec.revision);
  await ctx.owner.cancelSchedulesFor(rec.id);
  const text = rec.kind === "cancel" ? (rec.changeOf ? "Your meeting has been cancelled." : `${first(ctx)} has seen your request to cancel.`)
    : rec.kind === "message" ? `${first(ctx)} has your message.` : `${first(ctx)} has your details and will be in touch.`;
  await serverMessage(ctx, rec.threadId, text, outcomeCard(ctx, "approved_manual", "Seen", text));
  return { ok: true, request: await deliver(ctx, done, contact, "approved") };
}

async function bookSlot(ctx: Ctx, rec: RequestRecord, contact: Contact | undefined): Promise<DecideResult> {
  if (rec.kind === "message" || rec.kind === "lead" || rec.kind === "cancel") return settle(ctx, rec, contact);
  const slot = rec.acceptedSlot ?? "";
  const settings = await ctx.owner.settings();
  const fail = async (reason: "slot_taken" | "calendar_error"): Promise<DecideResult> => {
    const t = transition(rec, { type: "booking_failed", reason: reason === "slot_taken" ? "slot_taken" : "calendar_error" }, rec.revision);
    const back = t.ok ? { ...rec, ...t.state } : rec;
    await ctx.owner.casRequest(back, rec.revision);
    const alt = reason === "slot_taken" ? (await availability(ctx, settings.timezone, rec.lengthMin)).slots : [];
    return { ok: true, request: back, note: reason === "slot_taken" ? "That time was just taken. Pick another." : "The calendar could not be reached. Nothing was booked.", alternatives: alt };
  };

  // Idempotent on (request, slot): a replay never creates a second event.
  const prior = await ctx.owner.bookingFor(rec.id, slot);
  let eventId = prior?.eventId;
  let meetLink: string | undefined;
  if (!eventId) {
    if (slot && (await ctx.calendar.connected())) {
      const now = ctx.ports.now();
      const busy = await ctx.calendar.freeBusy(Math.min(now, Date.parse(slot)), Date.parse(slot) + DAY).catch(() => null);
      if (!busy) return fail("calendar_error");
      if (!slotStillFree(slot, rec.lengthMin, busy)) return fail("slot_taken");
      const r = await ctx.calendar.createEvent({
        requestId: rec.id, slot, lengthMin: rec.lengthMin,
        visitor: { name: contact?.name ?? "Visitor", contact: contact?.email ?? "", company: contact?.company }, need: rec.need,
      });
      if (!r.ok) return fail(r.reason === "slot_taken" ? "slot_taken" : "calendar_error");
      eventId = r.eventId;
      meetLink = r.meetLink;
    } else {
      eventId = "manual"; // no calendar connected: approved, but no event exists, so we never say "confirmed"
    }
    await ctx.owner.putBooking({ requestId: rec.id, slot, eventId });
  }

  const t = transition(rec, { type: "booked", eventId }, rec.revision);
  if (!t.ok) return { ok: false, code: "INVALID", request: rec };
  const done: RequestRecord = { ...rec, ...t.state, ...(meetLink ? { meetLink } : {}) };
  await ctx.owner.casRequest(done, rec.revision);
  await ctx.owner.cancelSchedulesFor(rec.id);
  // The new time is booked before the old one goes, so a failure never leaves the visitor with neither.
  const stale = eventId !== "manual" && rec.changeOf && !(await cancelBooking(ctx, rec.changeOf));
  const when = slot ? new Date(slot).toUTCString() : "";
  if (eventId === "manual") {
    const next = `${first(ctx)} will be in touch to arrange ${slot ? `it (${when})` : "a time"}.`;
    await serverMessage(ctx, rec.threadId, `${first(ctx)} approved your request. ${next}`, outcomeCard(ctx, "approved_manual", "Approved", `Approved. ${next}`));
  } else {
    await serverMessage(ctx, rec.threadId, `Confirmed: ${when}.`, outcomeCard(ctx, "confirmed", "Booked", `${when} for ${rec.lengthMin} minutes. A calendar invitation was sent.${meetLink ? ` Join: ${meetLink}` : ""}`, { start: slot, durationMinutes: rec.lengthMin }));
    if (hasCalendar(ctx.ports) && settings.followUps.callConfirmation && Date.parse(slot) - SCHEDULE.callConfirmationBefore > ctx.ports.now()) {
      await ctx.owner.addSchedule({ kind: "call_confirmation", runAt: Date.parse(slot) - SCHEDULE.callConfirmationBefore, requestId: rec.id });
    }
  }
  if (eventId !== "manual" && contact) await ctx.notifier.confirmOwner({ request: done, contact }).catch(() => false);
  // A booked time is formatted by the mailer from the request itself.
  return { ok: true, request: await deliver(ctx, done, contact, eventId === "manual" ? "approved" : "confirmed", eventId === "manual" ? when || undefined : undefined), ...(stale ? { note: "Booked, but the old meeting could not be removed. Delete it from your calendar." } : {}) };
}

// ---------- schedules ----------
/** Sends a decision email again after it failed. The decision itself is not repeated. */
export async function redeliver(ctx: Ctx, rec: RequestRecord): Promise<RequestRecord | undefined> {
  if (rec.delivery?.status !== "failed") return undefined;
  const kind = rec.status === "declined" ? "declined" : rec.acceptedSlot ? "confirmed" : "approved";
  return deliver(ctx, rec, await findContact(ctx, rec), kind, kind === "confirmed" ? rec.acceptedSlot : undefined);
}

export async function runSchedules(ctx: Ctx): Promise<number> {
  const now = ctx.ports.now();
  let n = 0;
  for (const s of await ctx.owner.dueSchedules(now)) {
    const rec = s.requestId ? await ctx.owner.getRequest(s.requestId) : undefined;
    const contact = rec ? await findContact(ctx, rec) : undefined;
    if (rec && contact) {
      if (s.kind === "owner_reminder" && rec.status === "pending" && !rec.reminded.owner) {
        await notifyOwner(ctx, rec, contact, "reminder");
        await ctx.owner.putRequest({ ...rec, reminded: { ...rec.reminded, owner: true } });
      } else if (s.kind === "visitor_update") {
        const f = dueFollowUp(rec, now - rec.createdAt, rec.reminded);
        if (f === "visitor_update" || (rec.status === "pending" && !rec.reminded.visitor)) {
          // Truthful: no decision yet, request stays open. Never implies acceptance.
          await serverMessage(ctx, rec.threadId, `Update: ${first(ctx)} has not decided yet. Your request is still open.`, outcomeCard(ctx, "pending", "Still waiting", `${first(ctx)} has not decided yet. Your request stays open.`));
          void ctx.notifier.emailVisitor({ to: contact.email, kind: "update", request: rec });
          await ctx.owner.putRequest({ ...rec, reminded: { ...rec.reminded, visitor: true } });
        }
      } else if (s.kind === "slot_nudge" && rec.status === "rescheduled" && !rec.reminded.nudge) {
        void ctx.notifier.emailVisitor({ to: contact.email, kind: "suggested", request: rec, detail: rec.suggestion });
        await ctx.owner.putRequest({ ...rec, reminded: { ...rec.reminded, nudge: true } });
      } else if (s.kind === "call_confirmation" && rec.status === "handled") {
        void ctx.notifier.emailVisitor({ to: contact.email, kind: "confirmed", request: rec, detail: rec.acceptedSlot });
      }
    }
    await ctx.owner.markScheduleDone(s.id);
    n++;
  }
  return n;
}

/** Cron: purge threads past retention, and requests past their retention. */
export async function purgeExpired(ctx: Ctx): Promise<{ threads: number; requests: number }> {
  const s = await ctx.owner.settings();
  const now = ctx.ports.now();
  let threads = 0;
  for (const t of await ctx.owner.listThreads()) {
    const meta = await ctx.threads(t.id).getMeta(t.id);
    if (!meta || now - meta.lastMessageAt > s.retentionDays * DAY) { await destroyThread(ctx, t.id, meta); threads++; }
  }
  let requests = 0;
  for (const r of await ctx.owner.listRequests()) {
    if (now - (r.decidedAt ?? r.createdAt) > s.requestRetentionDays * DAY) { await ctx.owner.deleteRequest(r.id); requests++; }
  }
  return { threads, requests };
}

/** Account deletion: every thread, then everything else held for the site. */
export async function wipeSite(ctx: Ctx): Promise<void> {
  for (const t of await ctx.owner.listThreads()) await destroyThread(ctx, t.id, await ctx.threads(t.id).getMeta(t.id));
  await ctx.owner.wipe();
}

// ---------- visitor privacy ----------
async function destroyThread(ctx: Ctx, threadId: string, meta?: ThreadMeta) {
  for (const h of meta?.resumeHashes ?? []) await ctx.owner.dropResume(h);
  for (const h of meta?.deviceTokenHashes ?? []) await ctx.owner.dropDevice(h);
  await ctx.threads(threadId).destroy(threadId); // keys derive from the id + keyId, so ciphertext is gone with it
  await ctx.owner.removeThread(threadId);
}

export async function exportThread(ctx: Ctx, meta: ThreadMeta) {
  return { threadId: meta.threadId, exportedAt: new Date(ctx.ports.now()).toISOString(), messages: (await readMessages(ctx, meta)).map((m) => ({ role: m.role, at: new Date(m.at).toISOString(), content: m.content })) };
}

export async function deleteThread(ctx: Ctx, meta: ThreadMeta) {
  const retained = (await ctx.owner.listRequests()).filter((r) => r.threadId === meta.threadId);
  for (const r of retained) await ctx.owner.putRequest({ ...r, threadId: "deleted" }); // break the link to the chat
  await destroyThread(ctx, meta.threadId, meta);
  return { deleted: true, retainedRequests: retained.length };
}

export async function issueResumeLink(ctx: Ctx, meta: ThreadMeta, host: string) {
  const token = newToken();
  const hash = await sha256Hex(token);
  await ctx.owner.putResume(hash, meta.threadId);
  await ctx.threads(meta.threadId).setMeta(meta.threadId, { resumeHashes: [...meta.resumeHashes, hash] });
  return { url: `https://${host}/?resume=${token}` };
}

export async function redeemResume(ctx: Ctx, token: string) {
  const hash = await sha256Hex(token);
  const threadId = await ctx.owner.takeResume(hash); // single use; rotated on recovery
  if (!threadId) return undefined;
  const store = ctx.threads(threadId);
  const meta = await store.getMeta(threadId);
  if (!meta) return undefined;
  const deviceToken = newToken();
  const deviceHash = await sha256Hex(deviceToken);
  await store.setMeta(threadId, { deviceTokenHashes: [...meta.deviceTokenHashes, deviceHash], resumeHashes: meta.resumeHashes.filter((h) => h !== hash) });
  await ctx.owner.putDevice(deviceHash, threadId);
  return { threadId, deviceToken };
}

export async function historyFor(ctx: Ctx, meta: ThreadMeta) {
  return (await readMessages(ctx, meta)).map((m) => ({ id: m.id, role: m.role === "user" ? ("visitor" as const) : m.role, text: m.content, complete: true, card: m.card, at: m.at }));
}

/** Messages after a given id, for reconnect recovery and reload (V09). */
export async function messagesAfter(ctx: Ctx, meta: ThreadMeta, afterId?: string) {
  const sentAt = (await ctx.owner.listRequests()).filter((r) => r.threadId === meta.threadId).map((r) => r.createdAt);
  const all = (await historyFor(ctx, meta))
    .map((m) => (m.card?.kind === "request_form" && sentAt.some((at) => at >= m.at) ? { ...m, card: undefined } : m))
    .filter((m) => m.text || m.card);
  const i = afterId ? all.findIndex((m) => m.id === afterId) : -1;
  return (i >= 0 ? all.slice(i + 1) : all).map(({ at: _at, ...m }) => m);
}

// ---------- takeover ----------
export async function setTakeover(ctx: Ctx, requestId: string, on: boolean) {
  const rec = await ctx.owner.getRequest(requestId);
  if (!rec) return false;
  await ctx.threads(rec.threadId).setMeta(rec.threadId, { takeover: on });
  await ctx.owner.log({ actor: "owner", action: on ? "takeover" : "handback", channel: "owner", result: "ok", detail: rec.id });
  return true;
}
export async function ownerReply(ctx: Ctx, requestId: string, text: string) {
  const rec = await ctx.owner.getRequest(requestId);
  if (!rec) return false;
  const meta = await ctx.threads(rec.threadId).getMeta(rec.threadId);
  if (!meta?.takeover) return false; // generation must be suspended first
  await appendMessage(ctx, meta, "owner", { content: text.slice(0, 2000) });
  return true;
}

/** One nudge a day at most: the list itself is in the dashboard. */
async function tellNewQuestion(ctx: Ctx) {
  const now = ctx.ports.now();
  const last = (await ctx.owner.section<{ at: number }>("questionNudge"))?.at ?? 0;
  if (now - last < DAY) return;
  await ctx.owner.setSection("questionNudge", { at: now });
  void ctx.notifier.tellOwner("A visitor asked something your assistant could not answer. Teach it on the Knowledge page of your dashboard.").catch(() => false);
}

// ---------- the chat turn ----------
function scoreFacts(facts: { id: string; fact: string; sourceUrl?: string }[], q: string) {
  const words = q.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
  return facts
    .map((f) => ({ f, s: words.reduce((n, w) => n + (f.fact.toLowerCase().includes(w) ? 1 : 0), 0) }))
    .filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 5).map((x) => x.f);
}

export async function* chatTurn(
  ctx: Ctx, input: { threadId?: string; deviceToken?: string; message: string; timezone: string },
): AsyncGenerator<SseEvent> {
  const reason = unavailableReason(ctx.gate, ctx.ports.now());
  if (reason) { yield { event: "error", data: { code: reason, message: "The assistant is unavailable." } }; return; }
  const opened = await openThread(ctx, input.threadId, input.deviceToken);
  if (!opened.ok) { yield { event: "error", data: { code: "forbidden", message: "This conversation is not available." } }; return; }
  const meta = opened.meta;
  yield { event: "thread", data: { threadId: meta.threadId, deviceToken: opened.deviceToken! } };

  const text = input.message.slice(0, 2000);
  await appendMessage(ctx, meta, "user", { content: text });
  const replyId = ctx.ports.id("m");
  if (meta.takeover) { yield { event: "done", data: { id: replyId } }; return; } // owner is replying personally

  const [{ facts, pages, policy, changedAt }, rules, persona] = await Promise.all([visitorKnowledge(ctx.owner), ctx.owner.rules(), ctx.owner.persona()]);
  const requests = policy.capabilities.requests === "ask";
  const actions = await actionSettings(ctx.owner);
  const on: Record<string, boolean> = {
    answer_from_profile: true, note_unanswered: actions.questions,
    check_availability: !!hasCalendar(ctx.ports), submit_request: requests,
    // Turning requests off turns off everything that collects a visitor's details.
    take_message: requests && actions.message, capture_lead: requests && actions.lead, request_change: requests && actions.change,
    share_link: actions.share && actions.links.length > 0,
  };
  const tools = TOOL_DEFS.filter((d) => on[d.name]);
  const quota = await takeAnswer(ctx.owner, ctx.ports.now());
  if (!quota.allowed) {
    if (quota.first) await ctx.owner.log({ actor: "system", action: "daily_limit_reached", channel: "chat", result: "blocked", at: ctx.ports.now() });
    // The model is not called, but a visitor can still reach the owner.
    yield { event: "delta", data: { id: replyId, text: `I have reached today's limit for answers.${requests ? " You can still send a request below." : " Please try again tomorrow."}` } };
    if (requests) yield { event: "card", data: { id: ctx.ports.id("card"), card: { kind: "request_form", dataNotice: `${ctx.gate.ownerName} will see what you write here. Your chat is not shared.` } } };
    yield { event: "done", data: { id: replyId } };
    return;
  }
  // Earlier replies may quote something since withdrawn or restricted, so the model does not see them again.
  const history = (await readMessages(ctx, meta)).filter((m) => m.role === "user" || m.at >= changedAt);
  // The last two questions, so a follow-up such as "and how long?" still finds the right page.
  const asked = history.filter((m) => m.role === "user").slice(-2).map((m) => m.content).join("\n");
  const system = buildConciergePrompt({ ownerName: ctx.gate.ownerName, ...persona }, facts,
    rules.filter((r) => r.active).map((r) => readBack(r.policy)), { calendar: !!hasCalendar(ctx.ports), capabilities: policy.capabilities, passages: relevantPassages(pages, asked), tools: tools.map((t) => t.name), links: actions.links });
  const messages: ChatMessage[] = history.slice(-20).map((m) => ({
    role: m.role === "user" ? "user" : "assistant",
    content: m.role === "user" ? wrapVisitorText(m.content) : m.content,
  }));
  // The just-appended visitor text is already last in `history`.
  const provider = ctx.ports.provider(ctx.gate);
  const session = `${ctx.gate.agentId}:${meta.threadId}`; // derived server-side, never from the caller
  let assistantText = "";
  const cards: Card[] = [];
  // A fact withdrawn or a permission tightened while the model is writing stops the reply.
  const overtaken = async () => (await knowledgeChangedAt(ctx.owner)) !== changedAt;
  const withheld: SseEvent = { event: "error", data: { code: "withheld", message: "I stopped that answer because what I can share just changed. Please ask again." } };

  try {
    for (let round = 0; round < 2; round++) {
      const calls: { id: string; name: string; args: any }[] = [];
      let roundText = "";
      for await (const ev of guard(provider.stream({ system, messages, tools, session }),
        (code) => void ctx.owner.log({ actor: "assistant", action: "tool_rejected", channel: "chat", result: code }))) {
        if (ev.type === "text" && (await overtaken())) { yield withheld; return; }
        if (ev.type === "text") {
          // A reply written after an action is a new paragraph, not the end of the last sentence.
          const delta = !roundText && assistantText ? `\n\n${ev.delta}` : ev.delta;
          assistantText += delta; roundText += ev.delta; yield { event: "delta", data: { id: replyId, text: delta } };
        }
        else if (ev.type === "tool_call") calls.push({ id: ev.id ?? `call_${round}_${calls.length}`, name: ev.name, args: ev.arguments });
      }
      if (!calls.length) break;
      messages.push({ role: "assistant", content: roundText, toolCalls: calls.map((c) => ({ id: c.id, name: c.name, arguments: c.args })) });

      // Noting a question after already answering needs no second reply.
      const quiet = !!roundText.trim() && calls.every((c) => c.name === "note_unanswered");
      for (const c of calls) {
        const reply = (content: string) => messages.push({ role: "tool", name: c.name, toolCallId: c.id, content });
        if (c.name === "answer_from_profile") {
          const hits = scoreFacts(facts, c.args.question);
          const found = [...hits.map((h) => `[${h.id}] ${h.fact}`), ...relevantPassages(pages, c.args.question).map(fencePassage)];
          reply(found.length ? found.join("\n") : "No matching facts. Say you do not know and offer to pass it on.");
        } else if (c.name === "note_unanswered" && on.note_unanswered) {
          if (await recordQuestion(ctx.owner, ctx.ports.id("q"), c.args.question, ctx.ports.now())) await tellNewQuestion(ctx);
          reply(`Noted for ${first(ctx)}. Tell the visitor you do not know yet, without promising an answer.`);
        } else if (c.name === "share_link" && on.share_link) {
          const link = actions.links.find((l) => l.id === c.args.id);
          if (link) { const card: Card = { kind: "link", title: link.label, url: link.url }; cards.push(card); yield { event: "card", data: { id: ctx.ports.id("c"), card } }; }
          reply(link ? "The link was shown to the visitor." : "There is no approved link with that id.");
        } else if ((c.name === "take_message" || c.name === "capture_lead" || c.name === "request_change") && on[c.name]) {
          const purpose = c.name === "take_message" ? "message" as const : c.name === "capture_lead" ? "lead" as const : c.args.change as "reschedule" | "cancel";
          const card: Card = {
            kind: "request_form", purpose,
            dataNotice: `${first(ctx)} will see your name, email and what you write here. Your chat is not shared.`,
            prefill: { name: c.args.visitor?.name, email: c.args.visitor?.contact, company: c.args.visitor?.company, need: c.args.need, budget: c.args.budget, timing: c.args.timing },
          };
          cards.push(card); yield { event: "card", data: { id: ctx.ports.id("c"), card } };
          reply("A form was shown to the visitor. Nothing has been sent or changed. Ask them to check it and press send.");
        } else if (c.name === "check_availability" && hasCalendar(ctx.ports)) {
          const a = await availability(ctx, c.args.timezone, c.args.duration_minutes);
          if (a.slots.length) {
            const card: Card = { kind: "slots", timezone: a.timezone, durationMinutes: a.durationMinutes, slots: a.slots };
            cards.push(card); yield { event: "card", data: { id: ctx.ports.id("c"), card } };
          }
          reply(a.slots.length ? "Open times were shown to the visitor as buttons." : "No open times. Offer to take a preferred time window as a request.");
        } else if (c.name === "submit_request" && requests) {
          // The model never files anything: the visitor checks the fields and sends them (spec 24.1).
          const slot: string | undefined = hasCalendar(ctx.ports) ? c.args.proposed_slots?.[0] : undefined;
          const card: Card = {
            kind: "request_form",
            ...(slot ? { slot: { start: slot, end: new Date(Date.parse(slot) + (await ctx.owner.settings()).meetingLengthMin * 60_000).toISOString() } } : {}),
            dataNotice: `${first(ctx)} will see your name, email and what you write here. Your chat is not shared.`,
            prefill: { kind: suggestKind(`${text} ${c.args.need ?? ""}`), name: c.args.visitor?.name, email: c.args.visitor?.contact, company: c.args.visitor?.company, need: c.args.need, budget: c.args.budget, timing: c.args.timing ?? (slot ? undefined : c.args.proposed_slots?.join("; ")) },
          };
          cards.push(card); yield { event: "card", data: { id: ctx.ports.id("c"), card } };
          reply("A form was shown to the visitor. Nothing has been sent. Ask them to check it and press send.");
        } else {
          reply("That is not available. Ask for their preferred times and offer the request form.");
        }
      }
      if (quiet) break;
    }
  } catch (e) {
    const code = e instanceof ProviderError ? e.code : "ERROR";
    await ctx.owner.log({ actor: "system", action: "provider_error", channel: "chat", tool: ctx.gate.providerKind, result: code });
    yield { event: "error", data: { code: "unavailable", message: "The assistant is unavailable. Leave a note instead." } };
    return;
  }

  if (await overtaken()) { yield withheld; return; }
  // Never store a model sentence as a booking receipt: cards are server-made, text is just text.
  await appendMessage(ctx, meta, "assistant", { content: assistantText, card: cards[cards.length - 1] });
  await ctx.owner.log({ actor: "assistant", action: "answered", channel: "chat", result: "ok" });
  yield { event: "done", data: { id: replyId } };
}

/** Offline note when the assistant is unavailable (V08). Stored before claiming delivery. */
export async function leaveNote(ctx: Ctx, note: { name: string; email: string; need: string }) {
  if ((await currentPolicy(ctx.owner)).capabilities.requests !== "ask") return { status: "requests_off" as const, message: `${first(ctx)} is not taking requests here.`, requestId: undefined };
  const threadId = ctx.ports.id("note");
  const o = await submitRequest(ctx, threadId, { visitor: { name: note.name, contact: note.email }, need: note.need, proposed_slots: [] }, "chat");
  return o;
}

export { compileRule };

/**
 * What the owner may read of a visitor thread. Nothing until they step in: a question alone never
 * discloses the transcript to the dashboard (spec section 20.1). Undecryptable messages are skipped.
 */
export async function ownerThread(ctx: Ctx, rec: RequestRecord, withMessages = true): Promise<{ takeover: boolean; deleted: boolean; messages: { id: string; role: "visitor" | "assistant" | "owner"; text: string; at: number }[] }> {
  if (rec.threadId.startsWith("api:")) return { takeover: false, deleted: false, messages: [] }; // machine callers have no visitor thread
  const meta = await ctx.threads(rec.threadId).getMeta(rec.threadId);
  if (!meta) return { takeover: false, deleted: true, messages: [] };
  if (!meta.takeover || !withMessages) return { takeover: !!meta.takeover, deleted: false, messages: [] };
  const msgs = await readMessages(ctx, meta);
  return { takeover: true, deleted: false, messages: msgs.map((m) => ({ id: m.id, role: m.role === "user" ? "visitor" as const : m.role, text: m.content, at: m.at })) };
}
