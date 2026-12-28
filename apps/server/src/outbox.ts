import type { Contact, KV, Notifier, RequestRecord } from "@knoqknoq/server/ports";

/**
 * Messages for the owner, waiting for the Hermes script to collect and deliver word for word.
 * A message counts as delivered once collected: if Telegram then fails, it is lost.
 */
export class Outbox implements Notifier {
  constructor(private kv: KV, private baseUrl: string) {}
  private n = 0;

  private async add(text: string) {
    await this.kv.put(`out:${String(Date.now()).padStart(15, "0")}:${String(this.n++).padStart(6, "0")}`, text);
    return true;
  }

  /** Returns what is waiting and removes it. */
  async take(): Promise<string> {
    const waiting = await this.kv.list<string>("out:");
    for (const [k] of waiting) await this.kv.delete(k);
    return waiting.map(([, text]) => text).join("\n\n---\n\n");
  }

  // The visitor's words are labelled as theirs, and the links come last.
  private describe(r: RequestRecord, c: Contact) {
    return [
      `${c.name}${c.company ? ` (${c.company})` : ""} <${c.email}>`,
      `They wrote: ${r.need}`,
      r.budget ? `Budget: ${r.budget}` : "",
      r.timing ? `Preferred times: ${r.timing}` : "",
    ].filter(Boolean).join("\n");
  }

  notifyOwner({ request, contact, actions, kind }: Parameters<Notifier["notifyOwner"]>[0]) {
    const links = [
      `Approve: ${this.baseUrl}/a/${actions.approve}`,
      actions.suggest ? `Suggest another time: ${this.baseUrl}/a/${actions.suggest}` : "",
      `Decline: ${this.baseUrl}/a/${actions.decline}`,
    ].filter(Boolean).join("\n\n");
    return this.add(`${kind === "reminder" ? "Still waiting" : "New request"}\n${this.describe(request, contact)}\n\n${links}`);
  }
  confirmOwner({ request, contact }: Parameters<Notifier["confirmOwner"]>[0]) {
    return this.add(`Booked: ${contact.name}, ${request.acceptedSlot ?? "time to be agreed"}`);
  }
  tellOwner(text: string) { return this.add(text); }
  /** No mail provider yet: the visitor reads the outcome in their thread. */
  async emailVisitor() { return false; }
}
