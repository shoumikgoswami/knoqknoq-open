import { build } from "esbuild";
import { gzipSync } from "node:zlib";
import { readFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
mkdirSync(join(root, "dist/cdn"), { recursive: true });
await build({
  entryPoints: [join(root, "src/loader/index.ts")],
  outfile: join(root, "dist/cdn/embed.js"),
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2020",
  legalComments: "none",
  logLevel: "warning",
});
const buf = readFileSync(join(root, "dist/cdn/embed.js"));
console.log(`embed.js ${buf.length} B raw, ${gzipSync(buf, { level: 9 }).length} B gzip`);
