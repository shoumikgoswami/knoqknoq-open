/** Normalise an owner-supplied site URL to a public HTTPS origin, or explain why not (spec O01). */
export type UrlResult = { ok: true; origin: string; hostname: string } | { ok: false; reason: string };

const PRIVATE_V4 = [/^10\./, /^127\./, /^169\.254\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^0\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./];

/** Hostname-level SSRF guard. Resolved IPs must be rechecked at fetch time as well. */
export function isNonPublicHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".ts.net")) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return PRIVATE_V4.some((r) => r.test(h));
  if (h.includes(":")) return h === "::1" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80") || h.startsWith("::ffff:");
  if (!h.includes(".")) return true;
  return false;
}

export function normaliseSiteUrl(input: string): UrlResult {
  let raw = input.trim();
  if (!raw) return { ok: false, reason: "Enter your website address." };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
  let u: URL;
  try { u = new URL(raw); } catch { return { ok: false, reason: "That does not look like a web address." }; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, reason: "Only web addresses are supported." };
  if (u.username || u.password) return { ok: false, reason: "Remove the username or password from the address." };
  if (u.port && u.port !== "443" && u.port !== "80") return { ok: false, reason: "Use the standard web port." };
  if (isNonPublicHost(u.hostname)) return { ok: false, reason: "That address is not a public website." };
  return { ok: true, origin: `https://${u.hostname}`, hostname: u.hostname };
}
