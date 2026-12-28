import { z } from "zod";

/** Edge contract the widget codes against. The edge Worker implements it. */

export const embedConfigSchema = z.object({
  name: z.string(),
  role: z.string(),
  photoUrl: z.string().optional(),
  status: z.string(),
  accent: z.string(),
  /** The owner's website look, for the standalone page. Checked again before use. */
  theme: z.unknown().optional(),
  greeting: z.string(),
  starters: z.array(z.string()),
  allowedOrigins: z.array(z.string()),
  processorNotice: z.string(),
  retentionDays: z.number(),
  paused: z.boolean(),
  available: z.boolean(),
  /** False when the owner has turned requests off: no form is offered, online or offline. */
  requests: z.boolean().optional(),
  /** Present only when the owner has the bot check switched on. */
  turnstileSiteKey: z.string().optional(),
});
export type EmbedConfig = z.infer<typeof embedConfigSchema>;

export const chatRequestSchema = z.object({
  threadId: z.string().optional(),
  deviceToken: z.string().optional(),
  message: z.string().min(1).max(2000), // same bound as the edge
  timezone: z.string(),
});
export type ChatRequest = z.infer<typeof chatRequestSchema>;

export const slotSchema = z.object({
  start: z.string(), // ISO 8601 UTC
  end: z.string(),
  label: z.string().optional(),
});
export type Slot = z.infer<typeof slotSchema>;

export const cardSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("service"),
    title: z.string(),
    price: z.string().optional(),
    description: z.string().optional(),
    quotePolicy: z.string().optional(),
  }),
  z.object({
    kind: z.literal("project"),
    name: z.string(),
    outcome: z.string(),
    sourceUrl: z.string().optional(),
    sourceLabel: z.string().optional(),
  }),
  z.object({
    kind: z.literal("slots"),
    durationMinutes: z.number(),
    timezone: z.string(),
    slots: z.array(slotSchema),
  }),
  z.object({ kind: z.literal("link"), title: z.string(), url: z.string() }),
  z.object({
    kind: z.literal("request_form"),
    /** What the form is for, when it is not a meeting or quote. */
    purpose: z.enum(["message", "lead", "reschedule", "cancel"]).optional(),
    slot: slotSchema.optional(),
    /** What the visitor already told the assistant. They check and edit it before anything is sent. */
    prefill: z.object({ kind: z.enum(["enquiry", "quote", "proposal", "meeting"]), name: z.string(), email: z.string(), company: z.string(), need: z.string(), budget: z.string(), timing: z.string() }).partial().optional(),
    dataNotice: z.string(),
    durationMinutes: z.number().optional(),
  }),
  z.object({
    kind: z.literal("outcome"),
    status: z.enum(["pending", "confirmed", "suggested", "declined"]),
    ownerName: z.string(),
    message: z.string(),
    start: z.string().optional(),
    durationMinutes: z.number().optional(),
    invitation: z.string().optional(),
    suggested: z.array(slotSchema).optional(),
  }),
]);
export type Card = z.infer<typeof cardSchema>;

export const threadEventSchema = z.object({ threadId: z.string(), deviceToken: z.string() });
export const deltaEventSchema = z.object({
  id: z.string(),
  text: z.string(),
  /** "assistant" by default; "owner" when the owner has taken over */
  from: z.enum(["assistant", "owner"]).optional(),
});
export const cardEventSchema = z.object({ id: z.string(), card: cardSchema });
export const doneEventSchema = z.object({ id: z.string() });
export const errorEventSchema = z.object({ code: z.string(), message: z.string() });

export const sseEventSchema = z.discriminatedUnion("event", [
  z.object({ event: z.literal("thread"), data: threadEventSchema }),
  z.object({ event: z.literal("delta"), data: deltaEventSchema }),
  z.object({ event: z.literal("card"), data: cardEventSchema }),
  z.object({ event: z.literal("done"), data: doneEventSchema }),
  z.object({ event: z.literal("error"), data: errorEventSchema }),
]);
export type SseEvent = z.infer<typeof sseEventSchema>;

export const slotsRequestSchema = z.object({
  timezone: z.string(),
  durationMinutes: z.number().optional(),
});
export const slotsResponseSchema = z.object({
  durationMinutes: z.number(),
  timezone: z.string(),
  slots: z.array(slotSchema),
});

/** Mirrors BriefSchema in the edge. The same object is sent to review and to submit. */
export const briefSchema = z.object({
  kind: z.enum(["enquiry", "quote", "proposal", "meeting", "message", "lead", "reschedule", "cancel"]),
  name: z.string().min(1).max(100),
  email: z.string().email().max(254),
  company: z.string().max(160).optional(),
  need: z.string().min(3).max(1000),
  audience: z.object({ count: z.number().int().positive(), unit: z.string().min(1).max(40) }).optional(),
  budget: z.string().max(120).optional(),
  timing: z.string().max(200).optional(),
  questions: z.array(z.string().min(1).max(200)).max(5),
  slot: z.string().optional(),
});
export type Brief = z.infer<typeof briefSchema>;
export const reviewResponseSchema = z.object({ reviewToken: z.string(), recipient: z.string(), purpose: z.string(), retention: z.string() });
export type Review = z.infer<typeof reviewResponseSchema>;
export const requestResponseSchema = z.object({ requestId: z.string(), status: z.string(), message: z.string().optional(), reference: z.string().optional() });

export const resumeLinkResponseSchema = z.object({ url: z.string() });
export const resumeBodySchema = z.object({ token: z.string() });
export const resumeResponseSchema = z.object({ threadId: z.string(), deviceToken: z.string() }).partial();

export const leaveNoteSchema = z.object({
  name: z.string().min(1).max(120),
  email: z.string().email().max(254),
  need: z.string().min(3).max(1000), // same bounds as the edge
});
export type LeaveNote = z.infer<typeof leaveNoteSchema>;

export const exportSchema = z.object({
  threadId: z.string().optional(),
  messages: z.array(z.object({ id: z.string(), role: z.string(), text: z.string(), at: z.string().optional() })),
}).passthrough();

/** Recover a thread by message id after a dropped stream (V09). */
export const messagesResponseSchema = z.object({
  messages: z.array(z.object({
    id: z.string(),
    role: z.enum(["visitor", "assistant", "owner"]),
    text: z.string(),
    complete: z.boolean().optional(),
    card: cardSchema.optional(),
  })),
});
