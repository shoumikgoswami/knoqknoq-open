import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { serve, type HttpBindings } from "@hono/node-server";
import { readConfig, readSite } from "./config";
import { buildServer, clientIp } from "./server";
import { openDatabase } from "./sqlite";

const config = readConfig(process.env);
const site = readSite(JSON.parse(readFileSync(config.KNOQ_SITE_FILE, "utf8")));
mkdirSync(dirname(config.KNOQ_DB), { recursive: true });
const server = await buildServer(config, site, openDatabase(config.KNOQ_DB));

serve({
  port: config.KNOQ_PUBLIC_PORT,
  fetch: (req, env) => {
    const { incoming } = env as HttpBindings;
    const forwarded = incoming.headers["x-forwarded-for"];
    return server.publicFetch(req, clientIp(config.KNOQ_TRUST_PROXY === "1", Array.isArray(forwarded) ? forwarded.join(",") : forwarded, incoming.socket.remoteAddress));
  },
});
serve({ hostname: config.KNOQ_PRIVATE_HOST, port: config.KNOQ_PRIVATE_PORT, fetch: server.privateFetch });

const run = () => server.tick().catch((e) => console.error("Scheduled work failed:", e instanceof Error ? e.message : e));
void run();
setInterval(run, 60_000);
console.log(`Knoqknoq: public port ${config.KNOQ_PUBLIC_PORT}, outbox on ${config.KNOQ_PRIVATE_HOST}:${config.KNOQ_PRIVATE_PORT}`);
