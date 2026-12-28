import type { RequestStatus } from "./request";

export type ApprovalEvent =
  | { type: "approve"; slot: string }
  | { type: "booked"; eventId: string }
  | { type: "booking_failed"; reason: "slot_taken" | "calendar_error" }
  | { type: "suggest"; text: string }
  | { type: "decline" };

export interface RequestState {
  status: RequestStatus;
  revision: number;
  decidedBy?: "owner" | "rule";
  bookingEventId?: string;
  acceptedSlot?: string;
  suggestion?: string;
}

export type Transition =
  | { ok: true; state: RequestState; sideEffect: "book" | "notify_decline" | "notify_suggestion" | "confirm_visitor" | "none" }
  | { ok: false; code: "STALE_REVISION" | "ALREADY_DECIDED" | "INVALID"; state: RequestState };

/**
 * Pure state machine for owner decisions. Replays are safe: an action that matches the stored
 * outcome returns the existing state with no side effect, so two taps (dashboard and Telegram) can
 * never create two events. The caller must persist `state` atomically against `expectedRevision`.
 */
export function transition(
  state: RequestState,
  ev: ApprovalEvent,
  expectedRevision: number,
  by: "owner" | "rule" = "owner",
): Transition {
  if (expectedRevision !== state.revision) return { ok: false, code: "STALE_REVISION", state };

  const next = (patch: Partial<RequestState>): RequestState => ({ ...state, ...patch, revision: state.revision + 1 });

  switch (ev.type) {
    case "approve":
      if (state.status === "handled" && (state.acceptedSlot ?? "") === ev.slot) return { ok: true, state, sideEffect: "none" };
      if (state.status === "confirming") return { ok: true, state, sideEffect: "none" }; // duplicate tap
      if (state.status !== "pending" && state.status !== "rescheduled") return { ok: false, code: "ALREADY_DECIDED", state };
      return { ok: true, state: next({ status: "confirming", acceptedSlot: ev.slot, decidedBy: by }), sideEffect: "book" };
    case "booked":
      if (state.status === "handled") return { ok: true, state, sideEffect: "none" };
      if (state.status !== "confirming") return { ok: false, code: "INVALID", state };
      return { ok: true, state: next({ status: "handled", bookingEventId: ev.eventId }), sideEffect: "confirm_visitor" };
    case "booking_failed":
      if (state.status !== "confirming") return { ok: false, code: "INVALID", state };
      // Back to pending so the owner can pick again. Never show a false confirmation.
      return { ok: true, state: next({ status: "pending", acceptedSlot: undefined }), sideEffect: "none" };
    case "suggest":
      if (state.status === "handled" || state.status === "declined") return { ok: false, code: "ALREADY_DECIDED", state };
      return { ok: true, state: next({ status: "rescheduled", suggestion: ev.text, decidedBy: by }), sideEffect: "notify_suggestion" };
    case "decline":
      if (state.status === "declined") return { ok: true, state, sideEffect: "none" };
      if (state.status === "handled" || state.status === "confirming") return { ok: false, code: "ALREADY_DECIDED", state };
      return { ok: true, state: next({ status: "declined", decidedBy: by }), sideEffect: "notify_decline" };
  }
}

/** Reminder timing from spec section 6 and 9, in milliseconds after submission. */
export const SCHEDULE = {
  ownerReminder: 4 * 3600_000,
  visitorUpdate: 24 * 3600_000,
  slotNudge: 2 * 24 * 3600_000,
  callConfirmationBefore: 24 * 3600_000,
} as const;

/** A reminder never changes the decision. Returns what to send, or null if nothing is due. */
export function dueFollowUp(state: RequestState, ageMs: number, reminded: { owner: boolean; visitor: boolean }) {
  if (state.status !== "pending") return null;
  if (ageMs >= SCHEDULE.visitorUpdate && !reminded.visitor) return "visitor_update" as const; // truthful, not acceptance
  if (ageMs >= SCHEDULE.ownerReminder && !reminded.owner) return "owner_reminder" as const;
  return null;
}
