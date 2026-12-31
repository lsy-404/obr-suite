import { DurableObject } from 'cloudflare:workers';
import type { Env, User } from './env';

const ITERATIONS = 100_000;
const WINDOW = 10 * 60_000;
const MAX_FAILS = 8;

const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map(x => x.toString(16).padStart(2, '0')).join('');
const bytes = (s: string) => Uint8Array.from(s.match(/../g) ?? [], x => parseInt(x, 16));
const nameKey = (name: string) => name.normalize('NFKC').trim().toLowerCase();

async function derive(password: string, salt: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, key, 256);
}

export type LoginResult = { user: User } | { error: 'taken' | 'wrong' | 'locked' };

export class Accounts extends DurableObject<Env> {
  private sql: SqlStorage;
  private hits = new Map<string, { count: number; until: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS users (uid TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE, salt TEXT, hash TEXT, subject TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS fails (key TEXT PRIMARY KEY, count INTEGER NOT NULL, until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS tickets (ticket TEXT PRIMARY KEY, uid TEXT NOT NULL, name TEXT NOT NULL, exp INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS tables (uid TEXT NOT NULL, room TEXT NOT NULL, name TEXT NOT NULL, owner INTEGER NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (uid, room)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
  }

  /** 每分钟计数只放内存，不占存储写入额度。 */
  allow(key: string, limit: number): boolean {
    const now = Date.now();
    if (this.hits.size > 5000) for (const [k, h] of this.hits) if (h.until <= now) this.hits.delete(k);
    const hit = this.hits.get(key);
    if (!hit || hit.until <= now) { this.hits.set(key, { count: 1, until: now + 60_000 }); return true; }
    return ++hit.count <= limit;
  }

  sessionKey(): string {
    const row = this.sql.exec<{ value: string }>("SELECT value FROM config WHERE key = 'session'").toArray()[0];
    if (row) return row.value;
    const value = hex(crypto.getRandomValues(new Uint8Array(32)));
    this.sql.exec("INSERT INTO config VALUES ('session', ?)", value);
    return value;
  }

  async register(name: string, password: string): Promise<LoginResult> {
    const key = nameKey(name);
    const salt = crypto.getRandomValues(new Uint8Array(16)), uid = crypto.randomUUID();
    const hash = hex(await derive(password, salt));
    // 派生密钥期间可能有同名注册完成，查重放在派生之后
    if (this.sql.exec('SELECT 1 FROM users WHERE name_key = ?', key).toArray().length) return { error: 'taken' };
    this.sql.exec('INSERT INTO users (uid, name, name_key, salt, hash) VALUES (?, ?, ?, ?, ?)', uid, name.trim(), key, hex(salt), hash);
    return { user: { uid, name: name.trim() } };
  }

  async login(name: string, password: string): Promise<LoginResult> {
    const key = nameKey(name), now = Date.now();
    const row = this.sql.exec<{ uid: string; name: string; salt: string | null; hash: string | null }>('SELECT uid, name, salt, hash FROM users WHERE name_key = ?', key).toArray()[0];
    if (!row) return { error: 'wrong' };
    const fail = this.sql.exec<{ count: number; until: number }>('SELECT count, until FROM fails WHERE key = ?', key).toArray()[0];
    if (fail && fail.until > now && fail.count >= MAX_FAILS) return { error: 'locked' };
    const good = row.salt && row.hash && (crypto.subtle as SubtleCrypto & { timingSafeEqual(a: ArrayBuffer, b: ArrayBuffer): boolean }).timingSafeEqual(await derive(password, bytes(row.salt)), bytes(row.hash).buffer);
    if (!good) {
      this.sql.exec('INSERT INTO fails VALUES (?1, 1, ?2) ON CONFLICT(key) DO UPDATE SET count = CASE WHEN until > ?3 THEN count + 1 ELSE 1 END, until = ?2', key, now + WINDOW, now);
      return { error: 'wrong' };
    }
    if (fail) this.sql.exec('DELETE FROM fails WHERE key = ?', key);
    return { user: { uid: row.uid, name: row.name } };
  }

  /** 按外部身份查找或新建账户。 */
  external(subject: string, suggested: string): User {
    const owner = this.sql.exec<{ uid: string; name: string }>('SELECT uid, name FROM users WHERE subject = ?', subject).toArray()[0];
    if (owner) return { uid: owner.uid, name: owner.name };
    const base = suggested.trim().slice(0, 20) || '冒险者';
    let name = base;
    for (let i = 2; this.sql.exec('SELECT 1 FROM users WHERE name_key = ?', nameKey(name)).toArray().length; i++) name = `${base}${i}`;
    const uid = crypto.randomUUID();
    this.sql.exec('INSERT INTO users (uid, name, name_key, subject) VALUES (?, ?, ?, ?)', uid, name, nameKey(name), subject);
    return { uid, name };
  }

  putTicket(ticket: string, user: User, ms: number): void {
    const now = Date.now();
    this.sql.exec('DELETE FROM tickets WHERE exp <= ?', now);
    this.sql.exec('INSERT OR REPLACE INTO tickets VALUES (?, ?, ?, ?)', ticket, user.uid, user.name, now + ms);
  }
  takeTicket(ticket: string): User | null {
    const row = this.sql.exec<{ uid: string; name: string; exp: number }>('DELETE FROM tickets WHERE ticket = ? RETURNING uid, name, exp', ticket).toArray()[0];
    return row && row.exp > Date.now() ? { uid: row.uid, name: row.name } : null;
  }

  /** 同一房间一小时内只刷新一次访问时间，减少写入。 */
  visit(uid: string, room: string, name: string, owner: boolean): void {
    this.sql.exec('INSERT INTO tables VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(uid, room) DO UPDATE SET name = ?3, ts = ?5 WHERE name <> ?3 OR ts < ?5 - 3600000', uid, room, name, owner ? 1 : 0, Date.now());
  }
  tables(uid: string): { room: string; name: string; owner: number }[] {
    return this.sql.exec<{ room: string; name: string; owner: number }>('SELECT room, name, owner FROM tables WHERE uid = ? ORDER BY ts DESC LIMIT 200', uid).toArray();
  }
  forget(uid: string, room: string): void { this.sql.exec('DELETE FROM tables WHERE uid = ? AND room = ?', uid, room); }
}
