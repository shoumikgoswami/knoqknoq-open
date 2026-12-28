import { z } from "zod";

export const RULE_KINDS = [
  "min_budget",
  "blocked_days",
  "hours_window",
  "meeting_length",
  "buffer_minutes",
  "max_per_day",
  "priority",
  "decline_topic",
  "require_field",
  "auto_book",
] as const;
export const ON_FAIL = ["ask_owner", "decline_politely", "ask_visitor"] as const;

export const PolicySchema = z.object({
  sentence: z.string().min(1).max(300),
  kind: z.enum(RULE_KINDS).or(z.literal("unenforceable")),
  params: z.record(z.unknown()).default({}),
  on_fail: z.enum(ON_FAIL).default("ask_owner"),
  unenforceable_reason: z.string().optional(),
});
export type Policy = z.infer<typeof PolicySchema>;

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function parseAmount(s: string): number | null {
  const m = s.match(/\$?\s*(\d+(?:[.,]\d+)?)\s*(k)?/i);
  if (!m) return null;
  const n = parseFloat(m[1]!.replace(",", ""));
  return m[2] ? n * 1000 : n;
}

const unenforceable = (sentence: string, reason: string): Policy => ({
  sentence,
  kind: "unenforceable",
  params: {},
  on_fail: "ask_owner",
  unenforceable_reason: reason,
});

/**
 * Deterministic compiler for the common sentence shapes. A model pass can handle the rest later.
 * Anything that fits no kind is saved as `unenforceable` with a reason, never silently dropped.
 */
export function compileRule(sentenceRaw: string): Policy {
  const sentence = sentenceRaw.trim();
  const s = sentence.toLowerCase();
  const make = (
    kind: Policy["kind"],
    params: Record<string, unknown>,
    on_fail: Policy["on_fail"],
  ): Policy => ({ sentence, kind, params, on_fail });

  if (!sentence) return unenforceable("(empty)", "Empty rule.");

  // Buffer first: "15 minute buffer" must not read as a meeting length.
  let m = s.match(/(\d+)\s*(?:min|minute)s?\s*(?:buffer|between|gap)|buffer of (\d+)/);
  if (m) return make("buffer_minutes", { minutes: Number(m[1] ?? m[2]) }, "ask_owner");

  // A budget needs a money signal, so "minimum 30 minute calls" is never read as a budget.
  m = s.match(/(?:under|below|less than|minimum|min\.?|at least)\b[^\d$]*(\$?\s*\d[\d.,]*\s*k?)/);
  if (m && /budget|\$|usd|\d\s*k\b/.test(s)) {
    const amount = parseAmount(m[1]!);
    if (amount != null) return make("min_budget", { amount, currency: "USD" }, "decline_politely");
  }

  m = s.match(/(?:max(?:imum)?|no more than|at most)\s*(\d+)\s*(?:calls?|meetings?)?\s*(?:a|per)\s*day/);
  if (m) return make("max_per_day", { count: Number(m[1]) }, "ask_owner");

  const days = DAYS.filter((d) => s.includes(d));
  if (days.length && /never|no |not|don'?t|block/.test(s)) {
    return make("blocked_days", { days: days.map((d) => DAYS.indexOf(d)) }, "ask_owner");
  }

  m = s.match(/between\s*(\d{1,2})(?::\d\d)?\s*(am|pm)?\s*(?:and|-|to)\s*(\d{1,2})(?::\d\d)?\s*(am|pm)?/);
  if (m) {
    const hour = (v: string, ap?: string) => {
      let n = Number(v);
      if (ap === "pm" && n < 12) n += 12;
      if (ap === "am" && n === 12) n = 0;
      return n;
    };
    return make(
      "hours_window",
      { start_hour: hour(m[1]!, m[2] ?? m[4]), end_hour: hour(m[3]!, m[4]) },
      "ask_owner",
    );
  }

  m = s.match(/(\d+)\s*(?:min|minute)/);
  if (m && /meeting|call|intro|length|max|only/.test(s)) {
    return make("meeting_length", { minutes: Number(m[1]) }, "ask_owner");
  }

  m = s.match(/(?:never take on|don'?t take on|don'?t do|won'?t do|decline)\s+(.+?)(?:\s+work|\s+projects?)?$/);
  if (m?.[1]) return make("decline_topic", { topic: m[1].trim() }, "decline_politely");

  m = s.match(/always ask for (?:a |an |the )?(.+?)(?: first)?$/);
  if (m?.[1]) return make("require_field", { field: m[1].trim() }, "ask_visitor");

  const who = s.match(/founders?|referrals?|investors?/);
  if (who && /priorit|first|always/.test(s)) return make("priority", { who: who[0] }, "ask_owner");

  if (/auto[- ]?book/.test(s)) return make("auto_book", {}, "ask_owner");

  return unenforceable(
    sentence,
    "This does not match a rule type Knoqknoq can check yet. Try naming a budget, day, hours, meeting length or topic.",
  );
}

/** Plain-sentence read-back shown to the owner so they can correct the interpretation. */
export function readBack(p: Policy): string {
  const x = p.params as Record<string, any>;
  switch (p.kind) {
    case "min_budget": return `Politely decline requests with a budget under $${x.amount}.`;
    case "blocked_days": return `Never offer ${(x.days as number[]).map((d) => DAYS[d]).join(", ")}.`;
    case "meeting_length": return `Meetings are ${x.minutes} minutes.`;
    case "buffer_minutes": return `Keep ${x.minutes} minutes free between meetings.`;
    case "max_per_day": return `At most ${x.count} meetings a day.`;
    case "hours_window": return `Only offer times between ${x.start_hour}:00 and ${x.end_hour}:00.`;
    case "decline_topic": return `Politely decline anything about "${x.topic}".`;
    case "require_field": return `Ask the visitor for ${x.field} before filing a request.`;
    case "priority": return `Put ${x.who} first.`;
    case "auto_book": return "Auto-book routine requests (needs your confirmation in Settings).";
    default: return `Needs review: ${p.unenforceable_reason ?? "cannot be enforced"}`;
  }
}
