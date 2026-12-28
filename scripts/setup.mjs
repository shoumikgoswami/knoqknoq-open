#!/usr/bin/env node
// Writes deploy/.env (with fresh random keys), deploy/site.json and the delivery script's config.
// Usage: node scripts/setup.mjs <domain> ["<model-url>" <model-name>] "<your name>"
// Existing files are never overwritten: the keys in .env decrypt stored chats.
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// With a Hermes "website" profile on this machine it is used as the model, and you give only a
// domain and your name. Otherwise give a model address and model name too.
const args = process.argv.slice(2);
const profile = process.env.KNOQ_HERMES_PROFILE ?? join(homedir(), ".hermes", "profiles", "website");
const hermes = args.length === 2 && existsSync(join(profile, "config.yaml")) && existsSync(join(profile, ".env"));
const [domain, modelUrl, model, ownerName] = hermes ? [args[0], "", "", args[1]] : args;
if (!ownerName || !/^[a-z0-9.-]+$/i.test(domain) || (!hermes && !/^https?:\/\//.test(modelUrl))) {
  console.error(`Usage with Hermes:    node scripts/setup.mjs hello.example.com "Your Name"
Usage with a model:   node scripts/setup.mjs hello.example.com https://openrouter.ai/api/v1 <model-name> "Your Name"
No Hermes website profile found at ${profile}.`);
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

const modelLines = hermes
  ? `COMPOSE_FILE=docker-compose.yml:docker-compose.hermes.yml
KNOQ_HERMES_SOCKET=/run/hermes/bridge.sock
KNOQ_HERMES_PROFILE=${profile}`
  : `KNOQ_MODEL_URL=${modelUrl}
KNOQ_MODEL_KEY=
KNOQ_MODEL=${model}`;

create("deploy/.env", `KNOQ_DOMAIN=${domain}
KNOQ_ADMIN_TOKEN=${key()}
KNOQ_DELIVERY_TOKEN=${delivery}
KNOQ_THREAD_KEY=${key()}
KNOQ_ACTION_KEY=${key()}
${modelLines}
`, 0o600);
// Readable by the container's user, and holds nothing secret.
create("deploy/site.json", JSON.stringify({ ownerName, role: "", timezone: "UTC", allowedOrigins: [], facts: [], rules: [] }, null, 2) + "\n", 0o644);
create("hermes/knoqknoq.json", JSON.stringify({ url: "http://127.0.0.1:8081", token: delivery }) + "\n", 0o600);
console.log(`\nNext: ${hermes ? "your Hermes is set as the model. Put" : "put your model key in deploy/.env and"} your facts and rules in deploy/site.json. See docs/SETUP.md.`);
