import { z } from "zod";

/** What a visitor agrees to share (spec 24.1). Strict: a key that was not reviewed is never accepted. */
export const BRIEF_NOTICE_VERSION = "brief-1";
export const BRIEF_KINDS = ["enquiry", "quote", "proposal", "meeting", "message", "lead", "reschedule", "cancel"] as const;
export type BriefKind = (typeof BRIEF_KINDS)[number];

export const BriefSchema = z.object({
  kind: z.enum(BRIEF_KINDS),
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().email().max(254),
  company: z.string().trim().max(160).optional(),
  need: z.string().trim().min(3).max(1000),
  audience: z.object({ count: z.number().int().positive().max(1_000_000_000), unit: z.string().trim().min(1).max(40) }).strict().optional(),
  budget: z.string().trim().max(120).optional(),
  timing: z.string().trim().max(200).optional(),
  questions: z.array(z.string().trim().min(1).max(200)).max(5).default([]),
  slot: z.string().datetime({ offset: true }).optional(),
}).strict();
export type Brief = z.infer<typeof BriefSchema>;

/** One spelling per brief, so the digest of what was reviewed matches what is submitted. */
export const canonicalBrief = (b: Brief): string => JSON.stringify([
  b.kind, b.name, b.email.toLowerCase(), b.company || null, b.need, b.audience ? [b.audience.count, b.audience.unit] : null,
  b.budget || null, b.timing || null, b.questions, b.slot ?? null,
]);

/** The form's starting choice, from the visitor's words. They can change it. */
export const suggestKind = (words: string): "enquiry" | "quote" | "proposal" | "meeting" =>
  /quote|price|estimate/i.test(words) ? "quote" : /proposal/i.test(words) ? "proposal" : /\b(meet|meeting|call|chat|talk)/i.test(words) ? "meeting" : "enquiry";
