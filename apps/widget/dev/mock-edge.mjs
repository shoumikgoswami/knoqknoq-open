// Tiny mock of the edge contract for local development and manual testing.
// Run: node dev/mock-edge.mjs   (PORT=8787). Serves dist/chat as the hello page if built.
import http from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.PORT ?? 8787);
const origins = (process.env.ALLOWED_ORIGINS ?? "http://localhost:5173,http://localhost:8788,http://127.0.0.1:8788").split(",");
const config = {
  name: "Maya Rao", role: "Product designer", status: "Replies within a few hours", accent: "#1a73e8",
  greeting: "Questions about my work? Ask my assistant.",
  starters: ["What do you charge?", "Have you worked on fintech?", "Request a meeting"],
  allowedOrigins: origins, processorNotice: "Messages are processed by a managed AI provider under a zero-retention agreement.",
  retentionDays: 30, paused: false, available: true,
};
const threads = new Map(); // id -> { token, messages: [] }
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function cors(req, res) {
  const o = req.headers.origin;
  if (o) { res.setHeader("access-control-allow-origin", o); res.setHeader("vary", "origin"); }
  res.setHeader("access-control-allow-headers", "content-type,x-device-token,accept");
  res.setHeader("access-control-allow-methods", "GET,POST,DELETE,OPTIONS");
}
const body = (req) => new Promise((r) => { let s = ""; req.on("data", (c) => (s += c)); req.on("end", () => { try { r(JSON.parse(s || "{}")); } catch { r({}); } }); });
const json = (res, code, v) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
const auth = (req) => { for (const [id, t] of threads) if (t.token === req.headers["x-device-token"]) return [id, t]; return null; };

async function chat(req, res) {
  const b = await body(req);
  let id = b.threadId, t = threads.get(id);
  if (!t || t.token !== b.deviceToken) { id = randomUUID(); t = { token: randomUUID(), messages: [] }; threads.set(id, t); }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const ev = (e, d) => res.write(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`);
  ev("thread", { threadId: id, deviceToken: t.token });
  const q = String(b.message ?? "").toLowerCase();
  t.messages.push({ id: randomUUID(), role: "visitor", text: b.message, complete: true });
  if (q.includes("offline")) { ev("error", { code: "paused", message: "The assistant is unavailable." }); return res.end(); }
  const mid = randomUUID();
  let reply = "Happy to help. I can share rates, show recent work or find a time to talk. What would you like?", card;
  if (/charge|price|rate|cost/.test(q)) { reply = "Projects start at a fixed price. Here is the summary."; card = { kind: "service", title: "Product design sprint", price: "From $4,000", description: "Two weeks, one focused outcome.", quotePolicy: "Larger scopes are quoted after a short call." }; }
  else if (/work|fintech|project/.test(q)) { reply = "Here is a relevant project."; card = { kind: "project", name: "Payments onboarding redesign", outcome: "Cut drop-off at identity checks by a third.", sourceUrl: "https://example.com/case-study", sourceLabel: "Read the case study" }; }
  else if (/book|call|meet/.test(q)) { reply = "Check these details and send them when you are happy."; card = { kind: "request_form", dataNotice: "Maya will see your name, email and what you write here. Your chat is not shared.", prefill: { need: "A short intro call", timing: "Next week, mornings" } }; }
  const parts = reply.split(/(?<=\s)/);
  for (const p of parts) { ev("delta", { id: mid, text: p }); await sleep(40); if (q.includes("drop") && p.includes("Happy")) { req.socket.destroy(); t.messages.push({ id: mid, role: "assistant", text: reply, complete: true }); return; } }
  if (card) { ev("card", { id: mid + "-card", card }); }
  ev("done", { id: mid });
  t.messages.push({ id: mid, role: "assistant", text: reply, complete: true });
  if (card) t.messages.push({ id: mid + "-card", role: "assistant", text: "", card, complete: true });
  res.end();
}

http.createServer(async (req, res) => {
  cors(req, res);
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  const u = new URL(req.url, "http://x");
  const p = u.pathname;
  try {
    if (p === "/api/embed-config") return json(res, 200, config);
    if (p === "/api/chat" && req.method === "POST") return await chat(req, res);
    if (p === "/api/chat/slots") return json(res, 404, { code: "NOT_FOUND" }); // no live times in the first release
    if (p === "/api/briefs/review") { await body(req); if (!auth(req)) return json(res, 401, { code: "auth" }); return json(res, 200, { reviewToken: randomUUID(), recipient: config.name, purpose: "So they can review this and reply to you. It is not used for marketing.", retention: "Kept for up to 365 days. Your chat is not shared." }); }
    if (p === "/api/briefs/submit") { await body(req); if (!auth(req)) return json(res, 401, { code: "auth" }); return json(res, 200, { requestId: randomUUID(), status: "pending", message: "Shared. This is waiting for review. It is not a quote or a booking." }); }
    if (p === "/api/leave-note") { await body(req); return json(res, 200, { ok: true }); }
    if (p === "/api/thread/messages") { const a = auth(req); if (!a) return json(res, 401, { code: "auth" }); return json(res, 200, { messages: a[1].messages }); }
    if (p === "/api/thread/export") { const a = auth(req); if (!a) return json(res, 401, {}); return json(res, 200, { threadId: a[0], messages: a[1].messages }); }
    if (p === "/api/thread" && req.method === "DELETE") { const a = auth(req); if (!a) return json(res, 401, {}); threads.delete(a[0]); res.writeHead(204); return res.end(); }
    if (p === "/api/thread/resume-link") { const a = auth(req); if (!a) return json(res, 401, {}); return json(res, 200, { url: `http://localhost:${port}/?resume=${a[1].token}` }); }
    if (p === "/api/thread/resume") { const b = await body(req); for (const [id, t] of threads) if (t.token === b.token) return json(res, 200, { threadId: id, deviceToken: t.token }); return json(res, 410, { code: "expired" }); }
    // static: hello page
    const file = join(root, "dist/chat", p === "/" ? "index.html" : p);
    if (file.startsWith(join(root, "dist/chat")) && existsSync(file) && statSync(file).isFile()) { res.writeHead(200, { "content-type": mime[extname(file)] ?? "application/octet-stream" }); return res.end(readFileSync(file)); }
    const cdn = join(root, "dist/cdn", p);
    if (p === "/embed.js" && existsSync(join(root, "dist/cdn/embed.js"))) { res.writeHead(200, { "content-type": "text/javascript" }); return res.end(readFileSync(join(root, "dist/cdn/embed.js"))); }
    json(res, 404, { code: "not_found" });
  } catch (e) { json(res, 500, { code: "error", message: String(e) }); }
}).listen(port, () => console.log(`mock edge on http://localhost:${port}  (allowed origins: ${origins.join(", ")})`));
