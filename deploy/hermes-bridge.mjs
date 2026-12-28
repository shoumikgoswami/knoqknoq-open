// Lets the app use the owner's Hermes without holding its key. It runs on the host's network, listens
// on a socket only the app shares, and forwards one thing: a chat request to the website profile.
import { chmodSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";

const SOCKET = "/run/hermes/bridge.sock";
const URL_ = process.env.HERMES_URL ?? "http://127.0.0.1:8642/p/website/v1/chat/completions";
const MAX = 256 * 1024;

// Visitors talk to this profile, so it must have no tools and no memory.
const profile = readFileSync("/hermes/config.yaml", "utf8").replace(/\r/g, "");
if (!/^platform_toolsets:\n(?:[ \t]+.*\n)*?[ \t]+api_server: \[\]$/m.test(profile) || !/^[ \t]+memory_enabled: false$/m.test(profile)) {
  console.error("Refusing to start: the Hermes website profile must have no api_server tools and memory off. See docs/SETUP.md.");
  process.exit(1);
}
const key = () => /^API_SERVER_KEY=["']?([^"'\r\n]+)/m.exec(readFileSync("/hermes/env", "utf8"))?.[1];
if (!key()) { console.error("Refusing to start: the website profile has no API_SERVER_KEY."); process.exit(1); }

rmSync(SOCKET, { force: true });
createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/chat") return res.writeHead(404).end();
  try {
    const chunks = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > MAX) return res.writeHead(413).end(); chunks.push(c); }
    const headers = { "content-type": "application/json", authorization: `Bearer ${key()}` };
    for (const h of ["x-hermes-session-id", "x-hermes-session-key"]) if (/^kq_[0-9a-f]{32}$/.test(req.headers[h] ?? "")) headers[h] = req.headers[h];
    const gone = new AbortController();
    res.on("close", () => gone.abort());
    const up = await fetch(URL_, { method: "POST", headers, body: Buffer.concat(chunks), redirect: "manual", signal: gone.signal });
    res.writeHead(up.status, { "content-type": "application/json" }).end(Buffer.from(await up.arrayBuffer()));
  } catch {
    if (!res.headersSent) res.writeHead(502).end();
  }
}).listen(SOCKET, () => { chmodSync(SOCKET, 0o666); console.log("Hermes bridge ready."); });
