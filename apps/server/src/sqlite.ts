import { DatabaseSync } from "node:sqlite";
import type { KV } from "@knoqknoq/server/ports";
import { KvOwnerData } from "@knoqknoq/server/stores";

export function openDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  // secure_delete overwrites removed rows, so a visitor's delete leaves nothing behind in the file.
  db.exec("PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON; PRAGMA busy_timeout = 5000;");
  db.exec("CREATE TABLE IF NOT EXISTS kv (ns TEXT NOT NULL, k TEXT NOT NULL, v TEXT NOT NULL, PRIMARY KEY (ns, k)) WITHOUT ROWID");
  return db;
}

/** The key-value surface the stores are written against, one namespace per store. */
export class SqliteKV implements KV {
  constructor(private db: DatabaseSync, private ns: string) {}
  async get<T>(k: string) {
    const row = this.db.prepare("SELECT v FROM kv WHERE ns = ? AND k = ?").get(this.ns, k) as { v: string } | undefined;
    return row ? (JSON.parse(row.v) as T) : undefined;
  }
  async put(k: string, v: unknown) {
    this.db.prepare("INSERT INTO kv (ns, k, v) VALUES (?, ?, ?) ON CONFLICT (ns, k) DO UPDATE SET v = excluded.v").run(this.ns, k, JSON.stringify(v));
  }
  async delete(k: string) {
    this.db.prepare("DELETE FROM kv WHERE ns = ? AND k = ?").run(this.ns, k);
  }
  async list<T>(prefix: string) {
    const rows = this.db.prepare("SELECT k, v FROM kv WHERE ns = ? AND k >= ? AND k < ? ORDER BY k").all(this.ns, prefix, `${prefix}\u{10ffff}`) as { k: string; v: string }[];
    return rows.map((r) => [r.k, JSON.parse(r.v) as T] as [string, T]);
  }
}

/**
 * Durable Objects run one request at a time, which made these two read-then-write methods atomic.
 * Node interleaves requests at every await, so they queue here. One instance per database.
 */
export class LockedOwnerData extends KvOwnerData {
  private queue: Promise<unknown> = Promise.resolve();
  private one<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run);
    this.queue = next.catch(() => undefined);
    return next;
  }
  override casRequest(...a: Parameters<KvOwnerData["casRequest"]>) { return this.one(() => super.casRequest(...a)); }
  override takeResume(hash: string) { return this.one(() => super.takeResume(hash)); }
}
