import { readFile } from "node:fs/promises";
import { join, normalize, extname, sep } from "node:path";
import { timingSafeEqual, createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { compileRule, type AgentGate } from "@knoqknoq/core";
import { OpenAICompatProvider, type ChatProvider } from "@knoqknoq/gateway";
import { createApp } from "@knoqknoq/server/app";
import { makeCtx, purgeExpired, runSchedules } from "@knoqknoq/server/service";
import { KvThreadStore } from "@knoqknoq/server/stores";
import type { Calendar, Ports } from "@knoqknoq/server/ports";
import type { Config, Site } from "./config";
import { Outbox } from "./outbox";
import { LockedOwnerData, SqliteKV } from "./sqlite";
import { HermesProvider, socketSend } from "./hermes";

const AGENT = "site";

/** Constant-time check of a Bearer header against the expected token. */
function bearerIs(header: string | null | undefined, token: string) {
  const hash = (s: string) => createHash("sha256").update(s).digest();
  return !!header && timingSafeEqual(hash(header), hash(`Bearer ${token}`));
}

const noCalendar: Calendar = {
  connected: async () => false,
  freeBusy: async () => [],
  cancelEvent: async () => false,
  createEvent: async () => ({ ok: false, reason: "error" }),
};

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png" };
const API = ["/api/", "/mcp", "/a2a", "/a/", "/openapi.json", "/.well-known/"];

export async function buildServer(config: Config, site: Site, db: DatabaseSync, opts: { provider?: ChatProvider; now?: () => number } = {}) {
  const publicUrl = (config.KNOQ_PUBLIC_URL ?? `https://${config.KNOQ_DOMAIN}`).replace(/\/$/, "");
  const gate: AgentGate = {
    agentId: AGENT, slug: AGENT, ownerName: site.ownerName, role: site.role, accent: site.accent,
    status: "live", entitlementActive: true, providerKind: config.KNOQ_HERMES_SOCKET ? "hermes" : "hosted", providerHealthy: true, hostnameVerified: true, configRevision: 1,
    publicHost: config.KNOQ_DOMAIN, allowedOrigins: [...site.allowedOrigins, new URL(publicUrl).origin],
  };

  const owner = new LockedOwnerData(new SqliteKV(db, "owner"));
  // site.json is the source of truth until the admin page exists.
  await owner.setFacts(site.facts.map((f, i) => ({ id: `f${i + 1}`, ownerSupplied: true, ...f })));
  await owner.setRules(site.rules.map((s, i) => ({ id: `r${i + 1}`, policy: compileRule(s), active: true })));
  await owner.setSettings({ timezone: site.timezone });

  const outbox = new Outbox(new SqliteKV(db, "outbox"), publicUrl, opts.now);
  const provider = opts.provider ?? (config.KNOQ_HERMES_SOCKET
    ? new HermesProvider(socketSend(config.KNOQ_HERMES_SOCKET))
    : new OpenAICompatProvider({ kind: "hosted", baseUrl: config.KNOQ_MODEL_URL!, apiKey: config.KNOQ_MODEL_KEY, model: config.KNOQ_MODEL! }));
  const limits = new Map<string, { n: number; reset: number }>();
  const now = opts.now ?? Date.now;

  const ports: Ports = {
    resolveHost: async (host) => (host === config.KNOQ_DOMAIN.toLowerCase() ? gate : undefined),
    owner: () => owner,
    threads: () => (id) => new KvThreadStore(new SqliteKV(db, `thread:${id}`)),
    provider: () => provider,
    calendar: () => noCalendar,
    notifier: () => outbox,
    rateLimit: async (key, limit, windowMs) => {
      const t = now();
      if (limits.size > 5000) for (const [k, v] of limits) if (t > v.reset) limits.delete(k);
      const cur = limits.get(key);
      if (!cur || t > cur.reset) { limits.set(key, { n: 1, reset: t + windowMs }); return true; }
      return ++cur.n <= limit;
    },
    secrets: { threadKek: config.KNOQ_THREAD_KEY, actionSigningKey: config.KNOQ_ACTION_KEY },
    now,
    id: (p) => `${p}_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
    ownerAuth: async (req) => (bearerIs(req.headers.get("authorization"), config.KNOQ_ADMIN_TOKEN) ? { ownerId: "owner", agentId: AGENT } : null),
    callerAuth: async () => null, // the MCP, A2A and REST doors are off
    botCheck: async () => true, // rate limits still apply
  };
  const app = createApp(ports);
  const widget = normalize(config.KNOQ_WIDGET_DIR);

  async function staticFile(pathname: string): Promise<Response> {
    const embed = pathname === "/embed.js";
    const root = join(widget, embed ? "cdn" : "chat");
    const file = join(root, pathname === "/" ? "index.html" : pathname);
    if (!file.startsWith(root + sep)) return new Response("Not found", { status: 404 });
    const body = await readFile(file).catch(() => null);
    if (!body) return new Response("Not found", { status: 404 });
    return new Response(body, { headers: {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      "content-security-policy": `frame-ancestors ${["'self'", ...site.allowedOrigins].join(" ")}; default-src 'self'; script-src 'self'; frame-src 'none'; connect-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; base-uri 'none'`,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    } });
  }

  /** Everything the internet can reach. `ip` is the visitor's address as the server saw it. */
  async function publicFetch(req: Request, ip: string): Promise<Response> {
    const { pathname } = new URL(req.url);
    if (!API.some((p) => pathname === p || pathname.startsWith(p))) return staticFile(pathname);
    const headers = new Headers(req.headers);
    headers.set("cf-connecting-ip", ip); // the header the app rate-limits on; always overwritten
    return app.fetch(new Request(req, { headers }));
  }

  /** The private listener: the delivery script reads waiting messages and says which were sent. */
  async function privateFetch(req: Request): Promise<Response> {
    const route = `${req.method} ${new URL(req.url).pathname}`;
    if (route !== "GET /outbox" && route !== "POST /outbox/delivered") return new Response("Not found", { status: 404 });
    if (!bearerIs(req.headers.get("authorization"), config.KNOQ_DELIVERY_TOKEN)) return new Response("Unauthorised", { status: 401 });
    if (req.method === "GET") return Response.json({ messages: await outbox.waiting() }, { headers: { "cache-control": "no-store" } });
    const body = (await req.json().catch(() => null)) as { ids?: unknown } | null;
    if (!Array.isArray(body?.ids) || !body.ids.every((i) => typeof i === "string")) return new Response("Bad request", { status: 400 });
    await outbox.delivered(body.ids);
    return new Response(null, { status: 204 });
  }

  let lastPurge = 0;
  async function tick() {
    const ctx = makeCtx(ports, gate);
    await runSchedules(ctx);
    if (now() - lastPurge > 86_400_000) { await purgeExpired(ctx); lastPurge = now(); }
  }

  return { publicFetch, privateFetch, tick, ports, owner, outbox };
}

/** The visitor's address: the proxy's entry when a proxy is trusted, else the socket's. */
export function clientIp(trustProxy: boolean, forwardedFor: string | undefined, socketAddress: string | undefined): string {
  const forwarded = trustProxy ? forwardedFor?.split(",").at(-1)?.trim() : undefined;
  return forwarded || socketAddress || "unknown";
}
