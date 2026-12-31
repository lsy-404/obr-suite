import { DurableObject } from 'cloudflare:workers';
import type { Env } from './env';

const CHUNK = 1_500_000;
const LOG_KEEP = 5000;

export interface CardRow { id: string; name: string; uploader: string; uploaded_at: string }
export interface LogEntry { id: string; ts: number; gm: boolean; [key: string]: unknown }

export class Room extends DurableObject<Env> {
  private sql: SqlStorage;
  private ready: boolean;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.ready = !!this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").toArray().length;
  }

  // 只读访问不建表，避免随意访问写入存储
  private ensure() {
    if (this.ready) return;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS cards (id TEXT PRIMARY KEY, name TEXT NOT NULL, uploader TEXT NOT NULL, uploaded_at TEXT NOT NULL, deleted INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS parts (card TEXT NOT NULL, part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (card, part));
      CREATE TABLE IF NOT EXISTS docs (key TEXT PRIMARY KEY, revision INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS log (id TEXT PRIMARY KEY, ts REAL NOT NULL, gm INTEGER NOT NULL, json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS log_ts ON log (ts);
    `);
    this.ready = true;
  }

  private meta(key: string): string | null {
    return this.ready ? this.sql.exec<{ value: string }>('SELECT value FROM meta WHERE key = ?', key).toArray()[0]?.value ?? null : null;
  }

  /** 首个认领者成为房主；其他账户返回 null。 */
  claim(uid: string): string | null {
    const owner = this.meta('owner');
    if (owner) return owner === uid ? this.meta('key') : null;
    this.ensure();
    const key = [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, '0')).join('');
    this.sql.exec("INSERT INTO meta VALUES ('owner', ?), ('key', ?)", uid, key);
    return key;
  }

  access(uid: string, key: string): { owner: boolean } | null {
    return key && this.meta('key') === key ? { owner: this.meta('owner') === uid } : null;
  }

  private card(id: string) {
    return this.ready ? this.sql.exec<CardRow & { deleted: number } & Record<string, SqlStorageValue>>('SELECT * FROM cards WHERE id = ?', id).toArray()[0] : undefined;
  }

  readCard(id: string): { state: 'ok'; data: Uint8Array } | { state: 'deleted' | 'missing' } {
    const row = this.card(id);
    if (!row) return { state: 'missing' };
    if (row.deleted) return { state: 'deleted' };
    const parts = this.sql.exec<{ data: ArrayBuffer }>('SELECT data FROM parts WHERE card = ? ORDER BY part', id).toArray().map(r => new Uint8Array(r.data));
    const data = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { data.set(p, at); at += p.length; }
    return { state: 'ok', data };
  }

  /** 已删除的卡返回 null；省略 uploader 时沿用原值。 */
  writeCard(id: string, data: Uint8Array, name: string, uploader?: string): CardRow | null {
    this.ensure();
    const old = this.card(id);
    if (old?.deleted) return null;
    const row: CardRow = { id, name: name || old?.name || id, uploader: uploader ?? old?.uploader ?? '', uploaded_at: new Date().toISOString() };
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('INSERT OR REPLACE INTO cards VALUES (?, ?, ?, ?, 0)', row.id, row.name, row.uploader, row.uploaded_at);
      this.sql.exec('DELETE FROM parts WHERE card = ?', id);
      for (let i = 0; i * CHUNK < data.length; i++) this.sql.exec('INSERT INTO parts VALUES (?, ?, ?)', id, i, data.slice(i * CHUNK, (i + 1) * CHUNK));
    });
    return row;
  }

  /** 仅在本地从未有过这张卡时写入。 */
  importCard(id: string, data: Uint8Array, name: string): void {
    if (!this.card(id)) this.writeCard(id, data, name, '');
  }

  deleteCard(id: string): void {
    this.ensure();
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("INSERT OR REPLACE INTO cards VALUES (?, '', '', '', 1)", id);
      this.sql.exec('DELETE FROM parts WHERE card = ?', id);
    });
  }

  readDocument(key: string): { revision: number; data: string } {
    return (this.ready && this.sql.exec<{ revision: number; data: string }>('SELECT revision, data FROM docs WHERE key = ?', key).toArray()[0]) || { revision: 0, data: 'null' };
  }

  writeDocument(key: string, expected: number, data: string): number | null {
    if (this.readDocument(key).revision !== expected) return null;
    this.ensure();
    this.sql.exec('INSERT OR REPLACE INTO docs VALUES (?, ?, ?)', key, expected + 1, data);
    return expected + 1;
  }

  appendLog(entries: { id: string; ts: number; gm: boolean; json: string }[]): void {
    this.ensure();
    this.ctx.storage.transactionSync(() => {
      for (const e of entries) this.sql.exec('INSERT OR IGNORE INTO log VALUES (?, ?, ?, ?)', e.id, e.ts, e.gm ? 1 : 0, e.json);
      this.sql.exec('DELETE FROM log WHERE rowid IN (SELECT rowid FROM log ORDER BY ts DESC, rowid DESC LIMIT -1 OFFSET ?)', LOG_KEEP);
    });
  }

  /** before 之前最新的 limit 条，按时间正序。 */
  readLog(gm: boolean, before: number, limit: number): string[] {
    if (!this.ready) return [];
    return this.sql.exec<{ json: string }>('SELECT json FROM log WHERE ts < ? AND gm <= ? ORDER BY ts DESC, rowid DESC LIMIT ?', before, gm ? 1 : 0, limit).toArray().map(r => r.json).reverse();
  }
}
