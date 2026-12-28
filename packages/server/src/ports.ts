import type { AgentGate, Interval, Policy, ProfileFact, RequestState, SubmitRequest } from "@knoqknoq/core";
import type { ChatProvider } from "@knoqknoq/gateway";

/** Minimal key-value surface. Durable Object storage and an in-memory Map both satisfy it. */
export interface KV {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  list<T>(prefix: string): Promise<[string, T][]>;
}

export interface ThreadMeta {
  threadId: string;
  agentId: string;
  deviceTokenHashes: string[];
  keyId: string;
  createdAt: number;
  lastMessageAt: number;
  requestId?: string;
  takeover?: boolean;
  resumeHashes: string[];
}
export interface StoredMessage {
  id: string;
  role: "user" | "assistant" | "owner";
  /** AES-GCM ciphertext of JSON {content, card?}. */
  enc: string;
  at: number;
}

/** One isolated store per visitor thread. */
export interface ThreadStore {
  create(meta: ThreadMeta): Promise<void>;
  getMeta(threadId: string): Promise<ThreadMeta | undefined>;
  setMeta(threadId: string, patch: Partial<ThreadMeta>): Promise<ThreadMeta | undefined>;
  append(threadId: string, m: StoredMessage): Promise<void>;
  list(threadId: string): Promise<StoredMessage[]>;
  destroy(threadId: string): Promise<void>;
}
export type ThreadStoreFor = (threadId: string) => ThreadStore;

export interface Contact { id: string; name: string; email: string; company?: string; firstChannel: string; firstSeen: number; notes?: string }

export interface RequestRecord extends RequestState {
  /** Google Meet link of the booked event. */
  meetLink?: string;
  id: string;
  threadId: string;
  contactId: string;
  need: string;
  budget?: string;
  timing?: string;
  proposedSlots: string[];
  source: "chat" | "mcp" | "a2a" | "rest";
  ruleApplied?: string;
  ruleReason?: string;
  /** Set for structured enquiries: what the visitor reviewed and agreed to share. */
  kind?: "enquiry" | "quote" | "proposal" | "meeting" | "message" | "lead" | "reschedule" | "cancel";
  /** For a reschedule or cancel: the booked request it is about. */
  changeOf?: string;
  audience?: { count: number; unit: string };
  questions?: string[];
  consent?: { id: string; capturedAt: number; noticeVersion: string; digest: string };
  delivery?: { status: "sent" | "failed"; at: number };
  createdAt: number;
  decidedAt?: number;
  reminded: { owner: boolean; visitor: boolean; nudge: boolean };
  lengthMin: number;
}

export interface ActivityEntry { id: string; at: number; actor: string; action: string; channel: string; tool?: string; rule?: string; result: string; detail?: string }
export interface AuditEntry extends ActivityEntry { policyRevision: number; seq?: number; prev?: string; hash?: string }
export interface Schedule { id: string; kind: "owner_reminder" | "visitor_update" | "slot_nudge" | "call_confirmation" | "recrawl"; runAt: number; requestId?: string; done?: boolean }
export interface A2ATask { id: string; requestId: string; callerId: string; pushUrl?: string }

export interface Persona { formality: 0 | 1 | 2; detail: 0 | 1 | 2; directness: 0 | 1 | 2; greeting?: string }

export interface OwnerSettings {
  timezone: string;
  meetingLengthMin: number;
  retentionDays: 7 | 14 | 30;
  requestRetentionDays: number;
  autoBook: boolean;
  access: { mcp: boolean; a2a: boolean; rest: boolean };
  followUps: { ownerReminder: boolean; visitorUpdate: boolean; slotNudge: boolean; callConfirmation: boolean };
  statusLine: string;
}

export interface OwnerData {
  facts(): Promise<ProfileFact[]>;
  setFacts(f: ProfileFact[]): Promise<void>;
  rules(): Promise<{ id: string; policy: Policy; active: boolean }[]>;
  setRules(r: { id: string; policy: Policy; active: boolean }[]): Promise<void>;
  persona(): Promise<Persona>;
  setPersona(p: Partial<Persona>): Promise<Persona>;
  /** Small named documents the owner API keeps per agent (profile, flags, embed, idempotency keys). */
  section<T>(name: string): Promise<T | undefined>;
  setSection(name: string, value: unknown): Promise<void>;
  settings(): Promise<OwnerSettings>;
  setSettings(p: Partial<OwnerSettings>): Promise<OwnerSettings>;
  getRequest(id: string): Promise<RequestRecord | undefined>;
  putRequest(r: RequestRecord): Promise<void>;
  deleteRequest(id: string): Promise<void>;
  /** Erases everything held for this site. Used when the owner deletes the account. */
  wipe(): Promise<void>;
  /** Compare-and-set on revision. Returns false when the stored revision moved. */
  casRequest(r: RequestRecord, expectedRevision: number): Promise<boolean>;
  listRequests(): Promise<RequestRecord[]>;
  findRequestByThread(threadId: string, need: string): Promise<RequestRecord | undefined>;
  putContact(c: Contact): Promise<void>;
  findContactByEmail(email: string): Promise<Contact | undefined>;
  getContact(id: string): Promise<Contact | undefined>;
  log(e: Omit<ActivityEntry, "id" | "at"> & { at?: number }): Promise<void>;
  activity(): Promise<ActivityEntry[]>;
  clearActivity(): Promise<void>;
  audit(now: number): Promise<AuditEntry[]>;
  auditIntact(): Promise<boolean>;
  addSchedule(s: Omit<Schedule, "id">): Promise<void>;
  dueSchedules(now: number): Promise<Schedule[]>;
  markScheduleDone(id: string): Promise<void>;
  cancelSchedulesFor(requestId: string): Promise<void>;
  putTask(t: A2ATask): Promise<void>;
  getTask(id: string): Promise<A2ATask | undefined>;
  putBooking(b: { requestId: string; slot: string; eventId: string }): Promise<void>;
  bookingFor(requestId: string, slot: string): Promise<{ eventId: string } | undefined>;
  countsByDay(): Promise<Record<string, number>>;
  addThread(id: string, createdAt: number): Promise<void>;
  listThreads(): Promise<{ id: string; createdAt: number }[]>;
  removeThread(id: string): Promise<void>;
  putDevice(hash: string, threadId: string): Promise<void>;
  getDevice(hash: string): Promise<string | undefined>;
  dropDevice(hash: string): Promise<void>;
  putResume(hash: string, threadId: string): Promise<void>;
  takeResume(hash: string): Promise<string | undefined>;
  dropResume(hash: string): Promise<void>;
}

export type { AgentGate, IntegrationConfig } from "@knoqknoq/core";

export interface Ports {
  resolveHost(host: string): Promise<AgentGate | undefined>;
  owner(agentId: string): OwnerData;
  threads(agentId: string): ThreadStoreFor;
  provider(gate: AgentGate): ChatProvider;
  calendar(agentId: string): Calendar;
  notifier(agentId: string): Notifier;
  rateLimit(key: string, limit: number, windowMs: number): Promise<boolean>;
  secrets: { threadKek: string; actionSigningKey: string };
  now(): number;
  id(prefix: string): string;
  /** Checks the owner's credentials. Null when unauthenticated. */
  ownerAuth(req: Request): Promise<{ ownerId: string; agentId: string } | null>;
  /** Verified identity for machine submissions (MCP, A2A, REST). Null when absent or invalid. */
  callerAuth(req: Request, agentId: string): Promise<{ id: string } | null>;
  /** Is the visitor Turnstile token valid? Always true when Turnstile is not configured. */
  botCheck(req: Request): Promise<boolean>;
  /** Public Turnstile site key the widget uses. Absent when the bot check is off. */
  turnstileSiteKey?: string;
  /**
   * Second-release features: live calendar, booking, suggested times and the MCP, A2A and REST doors.
   * Off unless set, so the first release can neither show nor run them.
   */
  p1?: boolean;
  /** A calendar is connected: real times, booking and suggested times. Does not open the P1 doors. */
  calendarOn?: boolean;
}

export const hasCalendar = (p: Ports) => !!(p.p1 || p.calendarOn);

export interface Calendar {
  connected(): Promise<boolean>;
  freeBusy(from: number, to: number): Promise<Interval[]>;
  /** Idempotent on (requestId, slot). */
  /** Removes an event made by createEvent. False when it could not be removed. */
  cancelEvent(eventId: string): Promise<boolean>;
  createEvent(a: { requestId: string; slot: string; lengthMin: number; visitor: SubmitRequest["visitor"]; need: string }): Promise<{ ok: true; eventId: string; meetLink?: string } | { ok: false; reason: "slot_taken" | "error" }>;
}

export interface Notifier {
  notifyOwner(a: { request: RequestRecord; contact: Contact; actions: { approve: string; suggest?: string; decline: string }; kind: "new" | "reminder" }): Promise<boolean>;
  /** A booked meeting, told to the owner on every channel they have. */
  confirmOwner(a: { request: RequestRecord; contact: Contact }): Promise<boolean>;
  /** A line of news for the owner, with nothing to decide. */
  tellOwner(text: string): Promise<boolean>;
  emailVisitor(a: { to: string; kind: "pending" | "approved" | "confirmed" | "declined" | "suggested" | "update"; request: RequestRecord; detail?: string }): Promise<boolean>;
}
