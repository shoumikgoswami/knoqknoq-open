/**
 * What the owner adds on top of the website: questions the assistant could not answer, uploaded
 * documents, approved links and which extra chat actions are switched on.
 */
import { cleanPageText, sharablePages, DOC_LIMITS, type CapabilityMap, type ProfilePage } from "@knoqknoq/core";
import type { OwnerData } from "./ports";

export interface Question { id: string; question: string; count: number; at: number }
export interface ActionSettings { message: boolean; lead: boolean; change: boolean; share: boolean; questions: boolean; links: { id: string; label: string; url: string }[] }
export const DEFAULT_ACTIONS: ActionSettings = { message: false, lead: false, change: false, share: true, questions: true, links: [] };
const MAX_QUESTIONS = 100;

export const actionSettings = async (owner: OwnerData): Promise<ActionSettings> => ({ ...DEFAULT_ACTIONS, ...((await owner.section<ActionSettings>("actions")) ?? {}) });

export const openQuestions = async (owner: OwnerData): Promise<Question[]> => (await owner.section<Question[]>("questions")) ?? [];

/** Keeps the question only: no visitor, no thread. True when it had not been asked before. */
export async function recordQuestion(owner: OwnerData, id: string, question: string, now: number): Promise<boolean> {
  const text = cleanPageText(question, 300);
  if (!text) return false;
  const all = await openQuestions(owner);
  const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const same = all.find((q) => key(q.question) === key(text));
  const next = same ? all.map((q) => (q === same ? { ...q, count: q.count + 1, at: now } : q)) : [{ id, question: text, count: 1, at: now }, ...all];
  await owner.setSection("questions", next.slice(0, MAX_QUESTIONS));
  return !same;
}

export const dropQuestion = async (owner: OwnerData, id: string) => owner.setSection("questions", (await openQuestions(owner)).filter((q) => q.id !== id));

// Each document has its own key, so one long file never pushes another past a storage value limit.
const docIds = async (owner: OwnerData) => (await owner.section<string[]>("documents")) ?? [];

export async function documents(owner: OwnerData): Promise<ProfilePage[]> {
  const all = await Promise.all((await docIds(owner)).map((id) => owner.section<ProfilePage>(`doc:${id}`)));
  return all.filter((d): d is ProfilePage => !!d);
}

export async function addDocument(owner: OwnerData, id: string, name: string, raw: string): Promise<"ok" | "empty" | "full"> {
  const text = cleanPageText(raw, DOC_LIMITS.maxChars);
  if (!text) return "empty";
  const title = cleanPageText(name, 160) || "Document";
  const before = await documents(owner);
  // Uploading a file again replaces it, and it waits for approval again.
  const same = before.find((d) => d.title === title);
  if (!same && before.length >= DOC_LIMITS.maxDocs) return "full";
  const doc: ProfilePage = { id: same?.id ?? id, url: `document:${title.replace(/[^\p{L}\p{N}._ -]/gu, "")}`, title, text, state: "pending" };
  await owner.setSection(`doc:${doc.id}`, doc);
  if (!same) await owner.setSection("documents", [...(await docIds(owner)), doc.id]);
  return "ok";
}

export async function setDocument(owner: OwnerData, id: string, action: "publish" | "withdraw" | "delete"): Promise<boolean> {
  const doc = await owner.section<ProfilePage>(`doc:${id}`);
  if (!doc) return false;
  if (action === "delete") {
    await owner.setSection("documents", (await docIds(owner)).filter((x) => x !== id));
    await owner.setSection(`doc:${id}`, null);
  } else await owner.setSection(`doc:${id}`, { ...doc, state: action === "publish" ? "published" : "withdrawn" });
  return true;
}

export const sharableDocuments = async (owner: OwnerData, caps: CapabilityMap) => sharablePages(await documents(owner), caps);
