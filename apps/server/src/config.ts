import { z } from "zod";

const secret = z.string().min(32, "needs at least 32 characters");

const Env = z.object({
  KNOQ_DOMAIN: z.string().min(1),
  /** The address visitors and approval links use. Defaults to https://KNOQ_DOMAIN. */
  KNOQ_PUBLIC_URL: z.string().url().optional(),
  KNOQ_ADMIN_TOKEN: secret,
  /** Lets the Hermes delivery script read the outbox and nothing else. */
  KNOQ_DELIVERY_TOKEN: secret,
  KNOQ_THREAD_KEY: secret,
  KNOQ_ACTION_KEY: secret,
  /** Set to use your own Hermes through the bridge; the three model settings are then ignored. */
  KNOQ_HERMES_SOCKET: z.string().optional(),
  KNOQ_MODEL_URL: z.string().url().optional(),
  KNOQ_MODEL_KEY: z.string().default(""),
  KNOQ_MODEL: z.string().min(1).optional(),
  KNOQ_SITE_FILE: z.string().default("site.json"),
  KNOQ_DB: z.string().default("data/knoq.db"),
  KNOQ_WIDGET_DIR: z.string().default("../widget/dist"),
  KNOQ_PUBLIC_PORT: z.coerce.number().int().default(8080),
  /** Outbox listener. Keep it on loopback or a private network address. */
  KNOQ_PRIVATE_HOST: z.string().default("127.0.0.1"),
  KNOQ_PRIVATE_PORT: z.coerce.number().int().default(8081),
  /** Set when a reverse proxy sits in front, so visitor addresses come from X-Forwarded-For. */
  KNOQ_TRUST_PROXY: z.enum(["0", "1"]).default("0"),
});

/** What the site knows and how it behaves. Edited by hand until the admin page exists. */
const Site = z.object({
  ownerName: z.string().min(1),
  role: z.string().default(""),
  timezone: z.string().default("UTC"),
  accent: z.string().default("#5855CA"),
  allowedOrigins: z.array(z.string().url()).default([]),
  facts: z.array(z.object({ fact: z.string().min(1), sourceUrl: z.string().url().optional() })).default([]),
  rules: z.array(z.string().min(1)).default([]),
});

export type Config = z.infer<typeof Env>;
export type Site = z.infer<typeof Site>;

/** Errors name the setting, never its value. */
function parse<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, value: unknown, what: string): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new Error(`${what}: ${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  return r.data;
}

export function readConfig(env: Record<string, string | undefined>): Config {
  const c = parse<Config>(Env, env, "Configuration");
  if (!c.KNOQ_HERMES_SOCKET && !(c.KNOQ_MODEL_URL && c.KNOQ_MODEL)) throw new Error("Configuration: set KNOQ_HERMES_SOCKET, or both KNOQ_MODEL_URL and KNOQ_MODEL");
  return c;
}
export const readSite = (json: unknown) => parse<Site>(Site, json, "site.json");
