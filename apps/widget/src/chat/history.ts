import type { Card } from "../contract";

export interface Msg {
  id: string;
  role: "visitor" | "assistant" | "owner";
  text: string;
  card?: Card;
  complete: boolean;
}

/** Lines the widget adds itself and the server never stores. */
const LOCAL = new Set(["intro", "expired", "deleted"]);

/**
 * After a dropped stream the server's history is the record. Messages shown on screen carry
 * temporary ids, so appending the history to them would show everything twice.
 * `pending` is what the visitor just sent; it is kept if the server never received it.
 */
export function restoreHistory(shown: Msg[], server: Msg[], pending: string): { msgs: Msg[]; answered: boolean } {
  const local = shown.filter((m) => LOCAL.has(m.id));
  const last = [...server].reverse().find((m) => m.role === "visitor");
  const received = !pending || last?.text === pending;
  const lost: Msg[] = received ? [] : [{ id: "unsent", role: "visitor", text: pending, complete: true }];
  return { msgs: [...local, ...server, ...lost], answered: received && server.at(-1)?.role !== "visitor" };
}

/** Replies the owner typed themselves, which arrive outside any stream. */
export function newOwnerReplies(shown: Msg[], server: Msg[]): Msg[] {
  const have = new Set(shown.map((m) => m.id));
  return server.filter((m) => m.role === "owner" && !have.has(m.id));
}
