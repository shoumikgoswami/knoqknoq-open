// Web Crypto only, so it runs on Workers, Node 22 and browsers. No platform imports.

const enc = new TextEncoder();
const dec = new TextDecoder();

export const toB64 = (b: ArrayBuffer | Uint8Array) => {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = "";
  for (const c of u) s += String.fromCharCode(c);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
export const fromB64 = (s: string) => {
  const p = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  return Uint8Array.from(atob(p), (c) => c.charCodeAt(0));
};

export async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Opaque resume or pairing token. Store only its hash. */
export function newToken(bytes = 32): string {
  return toB64(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function importKey(raw: Uint8Array, usages: KeyUsage[]) {
  return crypto.subtle.importKey("raw", raw as BufferSource, "AES-GCM", false, usages);
}

/** Derive a per-thread key from the key-encryption key (THREAD_KEK) and the thread id.
 *  Deleting the thread record and rotating its key id makes old ciphertext undecryptable. */
export async function deriveThreadKey(kekB64: string, threadId: string, keyId: string): Promise<Uint8Array> {
  const base = await crypto.subtle.importKey("raw", fromB64(kekB64) as BufferSource, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: enc.encode(threadId), info: enc.encode(`thread:${keyId}`) },
    base, 256);
  return new Uint8Array(bits);
}

export async function encryptText(key: Uint8Array, plaintext: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await importKey(key, ["encrypt"]), enc.encode(plaintext));
  return `${toB64(iv)}.${toB64(ct)}`;
}

export async function decryptText(key: Uint8Array, payload: string): Promise<string> {
  const [iv, ct] = payload.split(".");
  if (!iv || !ct) throw new Error("Malformed ciphertext");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(iv) as BufferSource }, await importKey(key, ["decrypt"]), fromB64(ct) as BufferSource);
  return dec.decode(pt);
}
