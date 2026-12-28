import { fromB64, toB64 } from "@knoqknoq/core";

/**
 * Verified identity for machine callers (MCP, A2A, REST). A token is bound to one agent and one
 * caller id, expires, and is signed with CALLER_SIGNING_KEY. The owner issues them from AI access.
 */
const key = (secret: string) => crypto.subtle.importKey("raw", new TextEncoder().encode(`caller:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

export async function signCallerToken(secret: string, agentId: string, callerId: string, expMs: number): Promise<string> {
  const payload = JSON.stringify({ a: agentId, c: callerId, e: expMs });
  const sig = await crypto.subtle.sign("HMAC", await key(secret), new TextEncoder().encode(payload));
  return `kqc_${toB64(new TextEncoder().encode(payload))}.${toB64(sig)}`;
}

export async function verifyCallerToken(secret: string, token: string, agentId: string, now: number): Promise<{ id: string } | null> {
  if (!token.startsWith("kqc_")) return null;
  const [p, s] = token.slice(4).split(".");
  if (!p || !s) return null;
  try {
    const payload = new TextDecoder().decode(fromB64(p));
    if (!(await crypto.subtle.verify("HMAC", await key(secret), fromB64(s) as BufferSource, new TextEncoder().encode(payload)))) return null;
    const j = JSON.parse(payload) as { a: string; c: string; e: number };
    if (j.a !== agentId || j.e < now || !j.c) return null; // scoped to this site only
    return { id: j.c };
  } catch { return null; }
}
