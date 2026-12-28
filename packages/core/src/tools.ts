import { z } from "zod";
import { RequestSchema } from "./request";

/** The only three skills a machine caller can reach (MCP, A2A, REST). */
export const PUBLIC_TOOLS = ["answer_from_profile", "check_availability", "submit_request"] as const;
/**
 * Everything a public chat may call. The extra ones only show the visitor something or note a question:
 * none of them sends, books or changes anything by itself.
 */
export const CHAT_TOOLS = [...PUBLIC_TOOLS, "note_unanswered", "share_link", "take_message", "capture_lead", "request_change"] as const;
export type PublicTool = (typeof PUBLIC_TOOLS)[number];
export type ChatTool = (typeof CHAT_TOOLS)[number];

export const AnswerFromProfileArgs = z.object({ question: z.string().trim().min(1).max(500) }).strict();
export const CheckAvailabilityArgs = z
  .object({ timezone: z.string().max(64).default("UTC"), duration_minutes: z.number().int().min(15).max(180).optional() })
  .strict();
/** A field the model got wrong is left blank; it never costs the visitor the whole form. */
const prefill = (max: number) => z.string().trim().max(max).optional().catch(undefined);
/**
 * Whatever is known so far. In chat this only prefills the form the visitor checks and sends; the
 * full contract (RequestSchema) is enforced when a request is actually filed. Unknown fields are dropped.
 * A time that is not a timestamp ("tomorrow 2pm") is kept as a preferred time.
 */
export const SubmitRequestArgs = z
  .object({
    visitor: z.object({ name: prefill(120), contact: prefill(200), company: prefill(160) }).optional().catch(undefined),
    need: prefill(1000),
    budget: prefill(120),
    timing: prefill(200),
    proposed_slots: z.array(z.string().trim().max(100)).max(10).optional().catch(undefined),
  })
  .transform(({ proposed_slots, ...a }) => {
    const exact = RequestSchema.shape.proposed_slots;
    const slots = (proposed_slots ?? []).filter((s) => exact.safeParse([s]).success);
    const loose = (proposed_slots ?? []).filter((s) => !slots.includes(s));
    const timing = [a.timing, ...loose].filter(Boolean).join("; ").slice(0, 200);
    return { ...a, ...(timing ? { timing } : {}), ...(slots.length ? { proposed_slots: slots.slice(0, 3) } : {}) };
  });

export const NoteUnansweredArgs = z.object({ question: z.string().trim().min(3).max(300) }).strict();
export const ShareLinkArgs = z.object({ id: z.string().trim().min(1).max(64) }).strict();
export const RequestChangeArgs = z
  .object({ change: z.enum(["reschedule", "cancel"]), timing: prefill(200), visitor: z.object({ name: prefill(120), contact: prefill(200) }).optional().catch(undefined) });

export const TOOL_SCHEMAS = {
  note_unanswered: NoteUnansweredArgs,
  share_link: ShareLinkArgs,
  take_message: SubmitRequestArgs,
  capture_lead: SubmitRequestArgs,
  request_change: RequestChangeArgs,
  answer_from_profile: AnswerFromProfileArgs,
  check_availability: CheckAvailabilityArgs,
  submit_request: SubmitRequestArgs,
} as const;

export type ToolCall = { name: string; arguments: unknown };
export type ValidatedCall =
  | { ok: true; name: ChatTool; args: any }
  | { ok: false; code: "UNKNOWN_TOOL" | "BAD_ARGS"; detail: string };

/** Model output is untrusted. Anything outside the contract is rejected, never executed. */
export function validateToolCall(call: ToolCall): ValidatedCall {
  if (!(CHAT_TOOLS as readonly string[]).includes(call.name)) {
    return { ok: false, code: "UNKNOWN_TOOL", detail: "Tool is not part of the public contract." };
  }
  const name = call.name as ChatTool;
  const parsed = TOOL_SCHEMAS[name].safeParse(call.arguments);
  if (!parsed.success) return { ok: false, code: "BAD_ARGS", detail: parsed.error.issues[0]?.message ?? "Invalid arguments" };
  return { ok: true, name, args: parsed.data };
}

/** JSON-schema-ish tool descriptions handed to a provider. */
export const TOOL_DEFS = [
  { name: "answer_from_profile", description: "Look up facts from the owner's verified profile to answer a question.",
    parameters: { type: "object", properties: { question: { type: "string" } }, required: ["question"] } },
  { name: "check_availability", description: "List open meeting times in the visitor's time zone. Free/busy only.",
    parameters: { type: "object", properties: { timezone: { type: "string" }, duration_minutes: { type: "integer" } } } },
  { name: "submit_request", description: "Show the visitor a request form, prefilled with what they told you, for them to check and send to the owner. Nothing is sent until they send it.",
    parameters: { type: "object", properties: {
      visitor: { type: "object", properties: { name: { type: "string" }, contact: { type: "string" }, company: { type: "string" } }, required: ["name", "contact"] },
      need: { type: "string" }, budget: { type: "string" }, timing: { type: "string" },
      proposed_slots: { type: "array", items: { type: "string" }, description: "Only times that check_availability listed. Otherwise leave this out and put their words in timing. Never ask the visitor to reformat a time." } } } },
  { name: "note_unanswered", description: "Record a question about the owner that the facts and excerpts do not answer, so the owner can teach you. Write the question without any names or contact details.",
    parameters: { type: "object", properties: { question: { type: "string" } }, required: ["question"] } },
  { name: "share_link", description: "Show the visitor one of the owner's approved links, by its id.",
    parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "take_message", description: "Show the visitor a short form to leave the owner a message. Nothing is sent until they send it.",
    parameters: { type: "object", properties: { visitor: { type: "object", properties: { name: { type: "string" }, contact: { type: "string" } } }, need: { type: "string" } } } },
  { name: "capture_lead", description: "When a visitor describes a project or need but is not asking for a meeting, show a form with their name, company and need so the owner can follow up. Nothing is sent until they send it.",
    parameters: { type: "object", properties: { visitor: { type: "object", properties: { name: { type: "string" }, contact: { type: "string" }, company: { type: "string" } } }, need: { type: "string" }, budget: { type: "string" }, timing: { type: "string" } } } },
  { name: "request_change", description: "Show a form to ask the owner to reschedule or cancel a meeting this visitor already has. The owner decides.",
    parameters: { type: "object", properties: { change: { type: "string", enum: ["reschedule", "cancel"] }, timing: { type: "string" }, visitor: { type: "object", properties: { name: { type: "string" }, contact: { type: "string" } } } }, required: ["change"] } },
] as const;
