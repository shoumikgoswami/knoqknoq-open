#!/usr/bin/env node
// Writes deploy/.env (with fresh random keys), deploy/site.json and the delivery script's config.
// Usage: node scripts/setup.mjs <domain> <model-url> <model-name> "<your name>"
// Existing files are never overwritten: the keys in .env decrypt stored chats.
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [domain, modelUrl, model, ownerName] = process.argv.slice(2);
if (!ownerName || !/^[a-z0-9.-]+$/i.test(domain) || !/^https?:\/\//.test(modelUrl)) {
  console.error('Usage: node scripts/setup.mjs hello.example.com https://openrouter.ai/api/v1 <model-name> "Your Name"');
  process.exit(1);
}
const at = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const key = () => randomBytes(32).toString("base64url");
const delivery = key();

function create(path, content, mode) {
  if (existsSync(at(path))) return console.log(`kept    ${path} (already there)`);
  writeFileSync(at(path), content, { mode });
  console.log(`created ${path}`);
}

create("deploy/.env", `KNOQ_DOMAIN=${domain}
KNOQ_ADMIN_TOKEN=${key()}
KNOQ_DELIVERY_TOKEN=${delivery}
KNOQ_THREAD_KEY=${key()}
KNOQ_ACTION_KEY=${key()}
KNOQ_MODEL_URL=${modelUrl}
KNOQ_MODEL_KEY=
KNOQ_MODEL=${model}
`, 0o600);
// Readable by the container's user, and holds nothing secret.
create("deploy/site.json", JSON.stringify({ ownerName, role: "", timezone: "UTC", allowedOrigins: [], facts: [], rules: [] }, null, 2) + "\n", 0o644);
create("hermes/knoqknoq.json", JSON.stringify({ url: "http://127.0.0.1:8081", token: delivery }) + "\n", 0o600);
console.log("\nNext: put your model key in deploy/.env and your facts and rules in deploy/site.json. See docs/SETUP.md.");
