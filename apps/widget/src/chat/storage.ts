/** Device token and thread id live only in this iframe's own localStorage. */
const K = { thread: "kq.thread", token: "kq.token" };

export interface Stored { threadId?: string; deviceToken?: string }

export function loadStored(s: Storage | undefined = safe()): Stored {
  if (!s) return {};
  return { threadId: s.getItem(K.thread) ?? undefined, deviceToken: s.getItem(K.token) ?? undefined };
}
export function saveStored(v: Stored, s: Storage | undefined = safe()) {
  if (!s) return;
  try {
    if (v.threadId) s.setItem(K.thread, v.threadId);
    if (v.deviceToken) s.setItem(K.token, v.deviceToken);
  } catch { /* storage full or blocked: continue in memory */ }
}
export function clearStored(s: Storage | undefined = safe()) {
  try { s?.removeItem(K.thread); s?.removeItem(K.token); } catch { /* ignore */ }
}
function safe(): Storage | undefined {
  try { return window.localStorage; } catch { return undefined; }
}
