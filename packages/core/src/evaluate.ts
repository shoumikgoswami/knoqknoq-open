import type { Policy } from "./rules";
import type { SubmitRequest } from "./request";

export type Decision =
  | { action: "ok"; rule?: undefined; reason?: undefined }
  | { action: "ask_owner" | "decline_politely" | "ask_visitor"; rule: string; reason: string };

export interface EvalContext {
  /** Meetings already booked or pending per local day key (YYYY-MM-DD). */
  countsByDay?: Record<string, number>;
  /** Day of week and hour for a slot in the OWNER's time zone. */
  ownerLocal: (iso: string) => { day: number; hour: number; dayKey: string };
}

/** Parse "about 8000 USD", "$8k", "8,000". Returns null when no number is found. */
export function parseBudget(text?: string): number | null {
  if (!text) return null;
  const m = text.replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*(k|m)?/i);
  if (!m) return null;
  const n = parseFloat(m[1]!);
  const mult = m[2]?.toLowerCase() === "k" ? 1000 : m[2]?.toLowerCase() === "m" ? 1_000_000 : 1;
  return n * mult;
}

/**
 * Rules run in application code, never in the model. The first failing rule decides, and the log
 * records which rule it was. Confidence from the model is ignored on purpose.
 */
export function evaluateRequest(policies: Policy[], req: SubmitRequest, ctx: EvalContext): Decision {
  for (const p of policies) {
    if (p.kind === "unenforceable") continue;
    const x = p.params as Record<string, any>;
    const fail = (reason: string): Decision => ({ action: p.on_fail, rule: p.sentence, reason });

    switch (p.kind) {
      case "min_budget": {
        const b = parseBudget(req.budget);
        if (b != null && b < x.amount) return fail(`Budget ${b} is under ${x.amount}.`);
        if (b == null && p.on_fail !== "decline_politely") return fail("No budget given.");
        break;
      }
      case "require_field": {
        const field = String(x.field).toLowerCase();
        const haystack = `${req.need} ${req.timing ?? ""}`.toLowerCase();
        if (/brief|scope|details?/.test(field) && req.need.trim().length < 40 && !haystack.includes(field)) {
          return fail(`Visitor has not supplied ${field}.`);
        }
        break;
      }
      case "decline_topic": {
        if (req.need.toLowerCase().includes(String(x.topic).toLowerCase())) {
          return fail(`Request mentions "${x.topic}".`);
        }
        break;
      }
      case "blocked_days": {
        for (const s of req.proposed_slots) {
          if ((x.days as number[]).includes(ctx.ownerLocal(s).day)) return fail("Slot is on a blocked day.");
        }
        break;
      }
      case "hours_window": {
        for (const s of req.proposed_slots) {
          const h = ctx.ownerLocal(s).hour;
          if (h < x.start_hour || h >= x.end_hour) return fail("Slot is outside the allowed hours.");
        }
        break;
      }
      case "max_per_day": {
        for (const s of req.proposed_slots) {
          const { dayKey } = ctx.ownerLocal(s);
          if ((ctx.countsByDay?.[dayKey] ?? 0) >= x.count) return fail("Day is already full.");
        }
        break;
      }
      default:
        break; // meeting_length, buffer_minutes, priority, auto_book are applied elsewhere
    }
  }
  return { action: "ok" };
}

/** Auto-book only when the owner turned it on AND the request passed every rule. */
export function canAutoBook(
  policies: Policy[],
  decision: Decision,
  opts: { ownerEnabled: boolean; verifiedContact: boolean; calendarActive: boolean },
): boolean {
  const hasRule = policies.some((p) => p.kind === "auto_book");
  return hasRule && opts.ownerEnabled && opts.verifiedContact && opts.calendarActive && decision.action === "ok";
}
