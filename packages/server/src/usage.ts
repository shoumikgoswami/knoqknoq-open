/** Measured model use, with a hard daily ceiling per site that is checked before any model call. */
import type { OwnerData } from "./ports";

export const DAILY_ANSWERS = 300;
const DAY = 86_400_000;

interface Usage { day: number; answers: number; refused: boolean }

export async function usageToday(owner: OwnerData, now: number): Promise<Usage> {
  const day = Math.floor(now / DAY);
  const u = await owner.section<Usage>("usage");
  return u?.day === day ? u : { day, answers: 0, refused: false };
}
export const resetsAt = (now: number) => (Math.floor(now / DAY) + 1) * DAY;

/** Counts one answer. `first` is true only for the first refusal of a day, so it is logged once. */
export async function takeAnswer(owner: OwnerData, now: number): Promise<{ allowed: boolean; first: boolean }> {
  const u = await usageToday(owner, now);
  if (u.answers >= DAILY_ANSWERS) {
    if (!u.refused) await owner.setSection("usage", { ...u, refused: true });
    return { allowed: false, first: !u.refused };
  }
  await owner.setSection("usage", { ...u, answers: u.answers + 1 });
  return { allowed: true, first: false };
}
