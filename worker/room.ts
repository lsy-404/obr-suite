import { DurableObject } from 'cloudflare:workers';
import type { Env } from './env';
import { Table } from './table';

const CHUNK = 1_500_000;
const LOG_KEEP = 5000;
const MAX_FILES = 500_000_000;

type Row = Record<string, SqlStorageValue>;
export interface CardRow { id: string; name: string; uploader: string; uploaded_at: string }
export interface FileRow { id: string; name: string; type: string; mime: string; width: number; height: number; size: number }
export interface LogEntry { id: string; ts: number; gm: boolean; [key: string]: unknown }

export class Room extends DurableObject<Env> {
  private sql: SqlStorage;
  private ready: boolean;
  private table: Table;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.ready = !!this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").toArray().length;
    this.table = new Table(ctx, this.sql);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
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
      CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, size INTEGER NOT NULL, ts INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS file_parts (file TEXT NOT NULL, part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (file, part));
      ${Table.schema}
    `);
    this.ready = true;
  }

  private meta(key: string): string | null {
    return this.ready ? this.sql.exec<{ value: string }>('SELECT value FROM meta WHERE key = ?', key).toArray()[0]?.value ?? null : null;
  }

  create(uid: string, name: string): boolean {
    if (this.meta('owner')) return false;
    this.ensure();
    const key = [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, '0')).join('');
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("INSERT INTO meta VALUES ('owner', ?), ('key', ?)", uid, key);
      this.table.create(uid, name, key);
    });
    return true;
  }

  /** 只有房主能删除整个房间。 */
  async destroy(uid: string): Promise<boolean> {
    if (this.meta('owner') !== uid) return false;
    for (const ws of this.ctx.getWebSockets()) ws.close(4004, 'deleted');
    await this.ctx.storage.deleteAll();
    this.ready = false;
    this.table = new Table(this.ctx, this.sql);
    return true;
  }

  rename(uid: string, name: string): boolean {
    if (this.meta('owner') !== uid) return false;
    this.sql.exec("INSERT OR REPLACE INTO meta VALUES ('name', ?)", name);
    return true;
  }

  async fetch(request: Request): Promise<Response> {
    if (!this.meta('name')) return new Response(null, { status: 404 });
    const uid = request.headers.get('x-uid')!, name = decodeURIComponent(request.headers.get('x-name')!);
    const { 0: client, 1: server } = new WebSocketPair();
    this.table.join(server, uid, name, request.headers.get('x-connection')!);
    return new Response(null, { status: 101, webSocket: client, headers: { 'sec-websocket-protocol': 'table', 'x-table-name': encodeURIComponent(this.meta('name')!), 'x-table-owner': this.meta('owner') === uid ? '1' : '0' } });
  }
  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void { if (typeof message === 'string') this.table.receive(ws, message); }
  webSocketClose(ws: WebSocket): void { this.table.leave(ws); }
  webSocketError(ws: WebSocket): void { this.table.leave(ws); }

  listFiles(): FileRow[] {
    return this.ready ? this.sql.exec<FileRow & Row>('SELECT id, name, type, mime, width, height, size FROM files ORDER BY ts DESC').toArray() : [];
  }
  writeFile(file: FileRow, data: Uint8Array): boolean {
    this.ensure();
    if (this.sql.exec<{ n: number }>('SELECT COALESCE(SUM(size), 0) AS n FROM files').one().n + file.size > MAX_FILES) return false;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('INSERT INTO files VALUES (?, ?, ?, ?, ?, ?, ?, ?)', file.id, file.name, file.type, file.mime, file.width, file.height, file.size, Date.now());
      for (let i = 0; i * CHUNK < data.length; i++) this.sql.exec('INSERT INTO file_parts VALUES (?, ?, ?)', file.id, i, data.slice(i * CHUNK, (i + 1) * CHUNK));
    });
    return true;
  }
  readFile(id: string): { mime: string; data: Uint8Array } | null {
    const row = this.ready ? this.sql.exec<{ mime: string }>('SELECT mime FROM files WHERE id = ?', id).toArray()[0] : undefined;
    return row ? { mime: row.mime, data: this.join('SELECT data FROM file_parts WHERE file = ? ORDER BY part', id) } : null;
  }
  deleteFile(id: string): void {
    this.sql.exec('DELETE FROM files WHERE id = ?', id);
    this.sql.exec('DELETE FROM file_parts WHERE file = ?', id);
  }
  private join(query: string, id: string): Uint8Array {
    const parts = this.sql.exec<{ data: ArrayBuffer }>(query, id).toArray().map(r => new Uint8Array(r.data));
    const data = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { data.set(p, at); at += p.length; }
    return data;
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
    return { state: 'ok', data: this.join('SELECT data FROM parts WHERE card = ? ORDER BY part', id) };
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
