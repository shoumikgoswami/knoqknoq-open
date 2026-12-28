import type { Policy } from "./rules";

export interface Interval { start: number; end: number } // epoch ms

export interface SlotOptions {
  now: number;
  /** Free/busy only. Never event titles. */
  busy: Interval[];
  policies: Policy[];
  ownerLocal: (ms: number) => { day: number; hour: number; minute: number; dayKey: string };
  horizonDays?: number;
  count?: number; // 3 to 5
  defaultLengthMin?: number;
  defaultHours?: { start: number; end: number };
  countsByDay?: Record<string, number>;
}

const MIN = 60_000;

/** Offer 3 to 5 real open times. A slot never overlaps busy time plus the buffer. */
export function generateSlots(o: SlotOptions): { start: string; end: string }[] {
  const pol = (k: string) => o.policies.find((p) => p.kind === k)?.params as Record<string, any> | undefined;
  const length = (pol("meeting_length")?.minutes ?? o.defaultLengthMin ?? 30) * MIN;
  const buffer = (pol("buffer_minutes")?.minutes ?? 0) * MIN;
  const hours = pol("hours_window")
    ? { start: pol("hours_window")!.start_hour as number, end: pol("hours_window")!.end_hour as number }
    : o.defaultHours ?? { start: 9, end: 17 };
  const blocked: number[] = pol("blocked_days")?.days ?? [0, 6].filter(() => !pol("blocked_days"));
  const perDay: number | undefined = pol("max_per_day")?.count;
  const want = Math.min(5, Math.max(3, o.count ?? 4));
  const horizon = o.now + (o.horizonDays ?? 14) * 24 * 60 * MIN;

  const out: { start: string; end: string }[] = [];
  const taken: Record<string, number> = { ...(o.countsByDay ?? {}) };
  const stepMs = 30 * MIN;
  // Start at the next half hour, at least an hour out so the owner is never ambushed.
  let t = Math.ceil((o.now + 60 * MIN) / stepMs) * stepMs;

  while (t < horizon && out.length < want) {
    const loc = o.ownerLocal(t);
    const endLoc = o.ownerLocal(t + length);
    const fitsHours =
      loc.hour >= hours.start && (endLoc.hour < hours.end || (endLoc.hour === hours.end && endLoc.minute === 0)) &&
      loc.dayKey === endLoc.dayKey;
    const dayOk = !blocked.includes(loc.day) && (perDay == null || (taken[loc.dayKey] ?? 0) < perDay);
    const clash = o.busy.some((b) => t < b.end + buffer && t + length > b.start - buffer);
    if (fitsHours && dayOk && !clash) {
      out.push({ start: new Date(t).toISOString(), end: new Date(t + length).toISOString() });
      taken[loc.dayKey] = (taken[loc.dayKey] ?? 0) + 1;
      // Spread offers: jump ahead so the list is not three back-to-back half hours.
      t += 3 * 60 * MIN;
      continue;
    }
    t += stepMs;
  }
  return out;
}

/** True when `slot` is still inside the offered, valid, non-busy set. Rechecked at approval time. */
export function slotStillFree(slotIso: string, lengthMin: number, busy: Interval[], bufferMin = 0): boolean {
  const s = Date.parse(slotIso);
  if (Number.isNaN(s)) return false;
  const e = s + lengthMin * MIN;
  const b = bufferMin * MIN;
  return !busy.some((x) => s < x.end + b && e > x.start - b);
}
