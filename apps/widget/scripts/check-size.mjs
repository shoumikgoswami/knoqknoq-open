import { gzipSync } from "node:zlib";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

export const LOADER_LIMIT = 30 * 1024;
export const PAGE_LIMIT = 150 * 1024;
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export function gz(path) { return gzipSync(readFileSync(path), { level: 9 }).length; }

export function walk(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** Returns a list of failures; empty means OK. */
export function check(distDir = join(root, "dist")) {
  const fails = [];
  const loader = join(distDir, "cdn/embed.js");
  if (!existsSync(loader)) fails.push("dist/cdn/embed.js missing: run build:loader");
  else {
    const n = gz(loader);
    console.log(`loader embed.js: ${n} B gzip (limit ${LOADER_LIMIT})`);
    if (n > LOADER_LIMIT) fails.push(`loader ${n} B gzip exceeds ${LOADER_LIMIT}`);
  }
  const chat = join(distDir, "chat");
  if (!existsSync(chat)) fails.push("dist/chat missing: run build:chat");
  else {
    // Everything the initial page loads: html + js/css + the self-hosted Inter woff2 files.
    const files = walk(chat).filter((f) => /\.(html|js|css|svg|woff2?)$/.test(f));
    const total = files.reduce((s, f) => s + gz(f), 0);
    for (const f of files) console.log(`  ${f.slice(chat.length + 1)}: ${gz(f)} B gzip`);
    console.log(`chat page weight: ${total} B gzip (limit ${PAGE_LIMIT})`);
    if (total > PAGE_LIMIT) fails.push(`chat page ${total} B gzip exceeds ${PAGE_LIMIT}`);
  }
  return fails;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const fails = check();
  if (fails.length) { console.error("SIZE CHECK FAILED\n" + fails.join("\n")); process.exit(1); }
  console.log("size check OK");
}
