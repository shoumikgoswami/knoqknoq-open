import type { Policy, ProfileFact } from "@knoqknoq/core";
import type {
  A2ATask, ActivityEntry, AuditEntry, Contact, KV, OwnerData, OwnerSettings, Persona, RequestRecord, Schedule,
  StoredMessage, ThreadMeta, ThreadStore,
} from "./ports";

export class MemoryKV implements KV {
  m = new Map<string, unknown>();
  async get<T>(k: string) { return this.m.get(k) as T | undefined; }
  async put(k: string, v: unknown) { this.m.set(k, structuredClone(v)); }
  async delete(k: string) { this.m.delete(k); }
  async list<T>(prefix: string) {
    return [...this.m.entries()].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, structuredClone(v) as T] as [string, T]);
  }
}

export const AUDIT_RETENTION_DAYS = 90;

/** Each ledger entry carries the previous entry's hash, so an edit or removal in the middle shows. */
async function ledgerHash(e: AuditEntry): Promise<string> {
  const fields = [e.prev, e.id, e.at, e.actor, e.action, e.channel, e.tool, e.rule, e.result, e.detail, e.policyRevision];
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(fields)));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const DEFAULT_SETTINGS: OwnerSettings = {
  timezone: "UTC",
  meetingLengthMin: 30,
  retentionDays: 30,
  requestRetentionDays: 365,
  autoBook: false, // off by default
  access: { mcp: false, a2a: false, rest: false }, // each interface is opt-in
  followUps: { ownerReminder: true, visitorUpdate: true, slotNudge: true, callConfirmation: true },
  statusLine: "Replies within a few hours",
};

/** Thread data, one instance per visitor thread. Messages are stored only as ciphertext. */
export class KvThreadStore implements ThreadStore {
  constructor(private kv: KV) {}
  async create(meta: ThreadMeta) { await this.kv.put("meta", meta); }
  getMeta() { return this.kv.get<ThreadMeta>("meta"); }
  async setMeta(_id: string, patch: Partial<ThreadMeta>) {
    const cur = await this.kv.get<ThreadMeta>("meta");
    if (!cur) return undefined;
    const next = { ...cur, ...patch };
    await this.kv.put("meta", next);
    return next;
  }
  async append(_id: string, m: StoredMessage) { await this.kv.put(`msg:${String(m.at).padStart(15, "0")}:${m.id}`, m); }
  async list() { return (await this.kv.list<StoredMessage>("msg:")).map(([, v]) => v); }
  async destroy() {
    for (const [k] of await this.kv.list("")) await this.kv.delete(k);
  }
}

/** All per-agent working data. Key layout keeps every query scoped to this agent's storage. */
export class KvOwnerData implements OwnerData {
  constructor(private kv: KV) {}
  private ledger: Promise<unknown> = Promise.resolve();
  private async all<T>(prefix: string) { return (await this.kv.list<T>(prefix)).map(([, v]) => v); }

  async facts() { return (await this.kv.get<ProfileFact[]>("facts")) ?? []; }
  setFacts(f: ProfileFact[]) { return this.kv.put("facts", f); }
  async rules() { return (await this.kv.get<{ id: string; policy: Policy; active: boolean }[]>("rules")) ?? []; }
  setRules(r: { id: string; policy: Policy; active: boolean }[]) { return this.kv.put("rules", r); }
  async persona(): Promise<Persona> { return (await this.kv.get<Persona>("persona")) ?? { formality: 1, detail: 1, directness: 1 }; }
  async setPersona(p: Partial<Persona>) { const n = { ...(await this.persona()), ...p }; await this.kv.put("persona", n); return n; }
  section<T>(name: string) { return this.kv.get<T>(`sec:${name}`); }
  setSection(name: string, value: unknown) { return this.kv.put(`sec:${name}`, value); }
  async settings() { return { ...DEFAULT_SETTINGS, ...((await this.kv.get<OwnerSettings>("settings")) ?? {}) }; }
  async setSettings(p: Partial<OwnerSettings>) { const n = { ...(await this.settings()), ...p }; await this.kv.put("settings", n); return n; }

  getRequest(id: string) { return this.kv.get<RequestRecord>(`req:${id}`); }
  putRequest(r: RequestRecord) { return this.kv.put(`req:${r.id}`, r); }
  deleteRequest(id: string) { return this.kv.delete(`req:${id}`); }
  async wipe() { for (const [k] of await this.kv.list("")) await this.kv.delete(k); }
  async casRequest(r: RequestRecord, expectedRevision: number) {
    // Durable Object input gates serialise this read-modify-write within one agent.
    const cur = await this.getRequest(r.id);
    if (!cur || cur.revision !== expectedRevision) return false;
    await this.putRequest(r);
    return true;
  }
  async listRequests() { return (await this.all<RequestRecord>("req:")).sort((a, b) => b.createdAt - a.createdAt); }
  async findRequestByThread(threadId: string, need: string) {
    return (await this.listRequests()).find((r) => r.threadId === threadId && r.need === need);
  }

  async putContact(c: Contact) {
    await this.kv.put(`contact:${c.email.toLowerCase()}`, c);
    await this.kv.put(`cid:${c.id}`, c.email.toLowerCase());
  }
  async getContact(id: string) {
    const email = await this.kv.get<string>(`cid:${id}`);
    return email ? this.kv.get<Contact>(`contact:${email}`) : undefined;
  }
  findContactByEmail(email: string) { return this.kv.get<Contact>(`contact:${email.toLowerCase()}`); }

  async log(e: Omit<ActivityEntry, "id" | "at"> & { at?: number }) {
    const at = e.at ?? Date.now();
    const id = `${String(at).padStart(15, "0")}:${Math.random().toString(36).slice(2, 8)}`;
    // Identifiers and outcomes only. Never chat bodies, credentials or contact details.
    await this.kv.put(`act:${id}`, { ...e, id, at });
    // The ledger is a second copy that clearing the activity feed does not touch.
    const policy = await this.section<{ revision: number }>("policy");
    // One at a time: hashing yields, and two writers must not both follow the same entry.
    const write = this.ledger.then(async () => {
      const head = await this.kv.get<{ seq: number; hash: string }>("audhead");
      const seq = (head?.seq ?? 0) + 1;
      const entry: AuditEntry = { ...e, id, at, policyRevision: policy?.revision ?? 0, seq, prev: head?.hash ?? "" };
      entry.hash = await ledgerHash(entry);
      await this.kv.put(`aud:${id}`, entry);
      await this.kv.put("audhead", { seq, hash: entry.hash });
    });
    this.ledger = write.catch(() => undefined);
    await write;
  }
  /** False when a stored entry was altered or one is missing. Entries aged out at the start are expected. */
  async auditIntact(): Promise<boolean> {
    await this.ledger;
    const chain = (await this.all<AuditEntry>("aud:")).filter((e) => e.seq !== undefined).sort((a, b) => a.seq! - b.seq!);
    for (let i = 0; i < chain.length; i++) {
      const e = chain[i]!;
      if (e.hash !== (await ledgerHash(e)) || (i > 0 && e.prev !== chain[i - 1]!.hash)) return false;
    }
    const head = await this.kv.get<{ hash: string }>("audhead");
    return !chain.length || head?.hash === chain.at(-1)!.hash;
  }
  /** Newest first. Events past the retention period are deleted as the ledger is read. */
  async audit(now: number) {
    const keep: AuditEntry[] = [];
    for (const [k, v] of await this.kv.list<AuditEntry>("aud:")) {
      if (v.at < now - AUDIT_RETENTION_DAYS * 86_400_000) await this.kv.delete(k);
      else keep.push(v);
    }
    return keep.reverse();
  }
  async activity() { return (await this.all<ActivityEntry>("act:")).reverse(); }
  async clearActivity() { for (const [k] of await this.kv.list("act:")) await this.kv.delete(k); }

  async addSchedule(s: Omit<Schedule, "id">) {
    const id = `${String(s.runAt).padStart(15, "0")}:${s.kind}:${s.requestId ?? ""}`;
    await this.kv.put(`sch:${id}`, { ...s, id });
  }
  async dueSchedules(now: number) { return (await this.all<Schedule>("sch:")).filter((s) => !s.done && s.runAt <= now); }
  async markScheduleDone(id: string) { const s = await this.kv.get<Schedule>(`sch:${id}`); if (s) await this.kv.put(`sch:${id}`, { ...s, done: true }); }
  async cancelSchedulesFor(requestId: string) {
    for (const [k, v] of await this.kv.list<Schedule>("sch:")) if (v.requestId === requestId && !v.done) await this.kv.put(k, { ...v, done: true });
  }

  putTask(t: A2ATask) { return this.kv.put(`task:${t.id}`, t); }
  getTask(id: string) { return this.kv.get<A2ATask>(`task:${id}`); }
  putBooking(b: { requestId: string; slot: string; eventId: string }) { return this.kv.put(`book:${b.requestId}:${b.slot}`, b); }
  bookingFor(requestId: string, slot: string) { return this.kv.get<{ eventId: string }>(`book:${requestId}:${slot}`); }

  addThread(id: string, createdAt: number) { return this.kv.put(`thr:${id}`, { id, createdAt }); }
  async listThreads() { return this.all<{ id: string; createdAt: number }>("thr:"); }
  removeThread(id: string) { return this.kv.delete(`thr:${id}`); }
  putDevice(hash: string, threadId: string) { return this.kv.put(`dev:${hash}`, threadId); }
  getDevice(hash: string) { return this.kv.get<string>(`dev:${hash}`); }
  dropDevice(hash: string) { return this.kv.delete(`dev:${hash}`); }
  putResume(hash: string, threadId: string) { return this.kv.put(`resume:${hash}`, threadId); }
  async takeResume(hash: string) {
    const t = await this.kv.get<string>(`resume:${hash}`);
    if (t) await this.kv.delete(`resume:${hash}`);
    return t;
  }
  dropResume(hash: string) { return this.kv.delete(`resume:${hash}`); }

  async countsByDay() {
    const out: Record<string, number> = {};
    const tz = (await this.settings()).timezone;
    for (const r of await this.listRequests()) {
      if (r.status === "declined") continue;
      const slot = r.acceptedSlot || r.proposedSlots[0];
      if (!slot) continue;
      const k = dayKey(Date.parse(slot), tz);
      out[k] = (out[k] ?? 0) + 1;
    }
    return out;
  }
}

export function localParts(ms: number, tz: string) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "numeric", minute: "numeric", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday!);
  return { day, hour: Number(p.hour), minute: Number(p.minute), dayKey: `${p.year}-${p.month}-${p.day}` };
}
export const dayKey = (ms: number, tz: string) => localParts(ms, tz).dayKey;
