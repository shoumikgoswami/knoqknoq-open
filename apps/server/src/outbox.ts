import type { Contact, KV, Notifier, RequestRecord } from "@knoqknoq/server/ports";

/** Undelivered messages hold visitor details, so they do not wait for ever. */
const KEEP_MS = 30 * 24 * 3600_000;

/**
 * Messages for the owner, waiting for the Hermes script to deliver word for word. A message stays
 * until the script says it was sent, so a failed or missing Telegram loses nothing.
 */
export class Outbox implements Notifier {
  constructor(private kv: KV, private baseUrl: string, private now: () => number = Date.now) {}
  private n = 0;

  private async add(text: string) {
    await this.kv.put(`out:${String(this.now()).padStart(15, "0")}:${String(this.n++).padStart(6, "0")}`, text);
    return true;
  }

  async waiting(): Promise<{ id: string; text: string }[]> {
    const out: { id: string; text: string }[] = [];
    for (const [k, text] of await this.kv.list<string>("out:")) {
      if (this.now() - Number(k.split(":")[1]) > KEEP_MS) await this.kv.delete(k);
      else out.push({ id: k, text });
    }
    return out;
  }

  async delivered(ids: string[]): Promise<void> {
    for (const id of ids) if (id.startsWith("out:")) await this.kv.delete(id);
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
