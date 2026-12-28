import { z } from "zod";

// Section 9 request contract. Every text field is untrusted data: bounded, never an instruction.
export const VisitorSchema = z.object({
  name: z.string().trim().min(1).max(120),
  contact: z.string().trim().min(3).max(200),
  company: z.string().trim().max(160).optional(),
});

export const RequestSchema = z.object({
  visitor: VisitorSchema,
  need: z.string().trim().min(3).max(1000),
  budget: z.string().trim().max(120).optional(),
  timing: z.string().trim().max(200).optional(),
  proposed_slots: z.array(z.string().datetime({ offset: true })).max(5).default([]),
  thread_id: z.string().min(1).max(64),
  // Confidence is informational only. It never grants permission.
  confidence: z.number().min(0).max(1).optional(),
});
export type SubmitRequest = z.infer<typeof RequestSchema>;

export const REQUEST_STATUSES = [
  "pending",
  "confirming",
  "handled",
  "declined",
  "rescheduled",
] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];
