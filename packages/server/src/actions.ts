import { fromB64, toB64 } from "@knoqknoq/core";

/** Signed, expiring approval-link tokens. Bound to one request and one action. */
export type ActionName = "approve" | "suggest" | "decline";

async function key(secret: string) {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function hmacB64(secret: string, payload: string): Promise<string> {
  return toB64(await crypto.subtle.sign("HMAC", await key(secret), new TextEncoder().encode(payload)));
}

export async function signAction(secret: string, requestId: string, action: ActionName, expMs: number, slot = ""): Promise<string> {
  const payload = `${requestId}.${action}.${expMs}.${slot}`;
  const sig = await crypto.subtle.sign("HMAC", await key(secret), new TextEncoder().encode(payload));
  return `${toB64(new TextEncoder().encode(payload))}.${toB64(sig)}`;
}

export async function verifyAction(
  secret: string, token: string, now: number,
): Promise<{ ok: true; requestId: string; action: ActionName; slot: string } | { ok: false; code: "MALFORMED" | "EXPIRED" | "BAD_SIGNATURE" }> {
  const [p, s] = token.split(".");
  if (!p || !s) return { ok: false, code: "MALFORMED" };
  let payload: string;
  try { payload = new TextDecoder().decode(fromB64(p)); } catch { return { ok: false, code: "MALFORMED" }; }
  let valid = false;
  try { valid = await crypto.subtle.verify("HMAC", await key(secret), fromB64(s) as BufferSource, new TextEncoder().encode(payload)); } catch { /* malformed */ }
  if (!valid) return { ok: false, code: "BAD_SIGNATURE" };
  const [requestId, action, exp, ...rest] = payload.split(".");
  const slot = rest.join("."); // an ISO time has a dot before the milliseconds
  if (!requestId || !["approve", "suggest", "decline"].includes(action ?? "")) return { ok: false, code: "MALFORMED" };
  if (Number(exp) < now) return { ok: false, code: "EXPIRED" };
  return { ok: true, requestId, action: action as ActionName, slot };
}
