import { applyItemOp, applyMeta, DEFAULT_FOG, DEFAULT_GRID, type Fog, type Grid, type ItemOp, type MetaUpdate, type Player, type TableItem } from '../src/table/items';

export const ROOM_KEY = 'com.obr-suite/cloud-key';
const FRAME = 400_000, MAX_ITEM = 1_500_000, MAX_ITEMS = 20_000, MAX_SCENES = 200;
const COLORS = ['#e57373', '#64b5f6', '#81c784', '#ffb74d', '#ba68c8', '#4dd0e1', '#f06292', '#aed581', '#ffd54f', '#7986cb'];

export interface Attachment { uid: string; player: Player }
interface SceneRow { id: string; name: string }
type Row = Record<string, SqlStorageValue>;
type Message = Record<string, any> & { t: string };

/** Shared state of one table: scenes, items, metadata and the connected players. */
export class Table {
  private scene = '';
  private items: Map<string, TableItem> | null = null;

  constructor(private ctx: DurableObjectState, private sql: SqlStorage) {}

  static schema = `
    CREATE TABLE IF NOT EXISTS scenes (id TEXT PRIMARY KEY, name TEXT NOT NULL, ord REAL NOT NULL, grid TEXT NOT NULL, fog TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS items (scene TEXT NOT NULL, id TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (scene, id)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS metadata (scope TEXT NOT NULL, key TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (scope, key)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS members (uid TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL, gm INTEGER NOT NULL);
  `;

  private rows<T extends Row>(query: string, ...args: unknown[]): T[] { return this.sql.exec<T>(query, ...args).toArray(); }
  private get active(): string { return this.rows<{ value: string }>("SELECT value FROM meta WHERE key = 'scene'")[0]?.value ?? ''; }
  private metadata(scope: string): Record<string, unknown> {
    return Object.fromEntries(this.rows<{ key: string; json: string }>('SELECT key, json FROM metadata WHERE scope = ?', scope).map(r => [r.key, JSON.parse(r.json)]));
  }
  private load(): Map<string, TableItem> {
    const active = this.active;
    if (!this.items || this.scene !== active) {
      this.scene = active;
      this.items = new Map(this.rows<{ id: string; json: string }>('SELECT id, json FROM items WHERE scene = ?', active).map(r => [r.id, JSON.parse(r.json)]));
    }
    return this.items;
  }

  create(uid: string, name: string, key: string): void {
    this.sql.exec("INSERT INTO meta VALUES ('name', ?)", name);
    this.sql.exec('INSERT INTO metadata VALUES (?, ?, ?)', 'room', ROOM_KEY, JSON.stringify(key));
    this.sql.exec('INSERT INTO members VALUES (?, ?, ?, 1)', uid, '', COLORS[0]);
    this.addScene('场景 1');
  }
  private addScene(name: string): string {
    const id = crypto.randomUUID();
    const ord = this.rows<{ n: number | null }>('SELECT MAX(ord) AS n FROM scenes')[0]?.n ?? 0;
    this.sql.exec('INSERT INTO scenes VALUES (?, ?, ?, ?, ?)', id, name.slice(0, 60) || '新场景', (ord as number) + 1, JSON.stringify(DEFAULT_GRID), JSON.stringify(DEFAULT_FOG));
    this.sql.exec("INSERT OR REPLACE INTO meta VALUES ('scene', ?)", id);
    return id;
  }

  private member(uid: string, name: string): { name: string; color: string; gm: boolean } {
    const row = this.rows<{ name: string; color: string; gm: number }>('SELECT name, color, gm FROM members WHERE uid = ?', uid)[0];
    if (row?.name) return { name: row.name, color: row.color, gm: !!row.gm };
    const color = row?.color ?? COLORS[this.rows<{ n: number }>('SELECT COUNT(*) AS n FROM members')[0].n % COLORS.length];
    this.sql.exec('INSERT INTO members VALUES (?1, ?2, ?3, 0) ON CONFLICT(uid) DO UPDATE SET name = ?2', uid, name, color);
    return { name, color, gm: !!row?.gm };
  }

  private sockets(): { ws: WebSocket; at: Attachment }[] {
    return this.ctx.getWebSockets().map(ws => ({ ws, at: ws.deserializeAttachment() as Attachment })).filter(x => x.at);
  }
  private send(ws: WebSocket, message: object): void { try { ws.send(JSON.stringify(message)); } catch {} }
  private relay(message: object, except?: WebSocket): void {
    const text = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets()) if (ws !== except) try { ws.send(text); } catch {}
  }

  join(ws: WebSocket, uid: string, name: string, connectionId: string): void {
    // 断线重连沿用原连接编号，旧连接可能还没收到关闭事件
    for (const s of this.sockets()) if (s.at.player.connectionId === connectionId && s.at.uid === uid) { s.ws.serializeAttachment(null); s.ws.close(4000, 'replaced'); }
    if (this.sockets().some(s => s.at.player.connectionId === connectionId)) connectionId = crypto.randomUUID();
    const m = this.member(uid, name);
    const player: Player = { id: uid, connectionId, name: m.name, color: m.color, role: m.gm ? 'GM' : 'PLAYER', metadata: {}, syncView: false };
    const peers = this.sockets().map(s => s.at.player);
    this.ctx.acceptWebSocket(ws);
    ws.serializeAttachment({ uid, player } satisfies Attachment);
    this.send(ws, { t: 'hello', player, peers, name: this.rows<{ value: string }>("SELECT value FROM meta WHERE key = 'name'")[0]?.value ?? '', room: this.metadata('room'), scenes: this.scenes() });
    this.sendScene([ws]);
    this.relay({ t: 'join', player }, ws);
  }
  private scenes(): SceneRow[] { return this.rows<{ id: string; name: string }>('SELECT id, name FROM scenes ORDER BY ord'); }

  /** Sends the active scene in parts so no message grows with the item count. */
  private sendScene(targets: WebSocket[]): void {
    const items = this.load(), id = this.scene;
    const row = this.rows<{ grid: string; fog: string }>('SELECT grid, fog FROM scenes WHERE id = ?', id)[0];
    const parts: string[] = [];
    if (row) {
      parts.push(`{"t":"scene","id":${JSON.stringify(id)},"grid":${row.grid},"fog":${row.fog},"meta":${JSON.stringify(this.metadata(id))}}`);
      let batch: string[] = [], size = 0;
      const flush = () => { if (batch.length) parts.push(`{"t":"items","items":[${batch.join(',')}]}`); batch = []; size = 0; };
      for (const item of items.values()) {
        const json = JSON.stringify(item);
        if (size + json.length > FRAME) flush();
        batch.push(json); size += json.length;
      }
      flush();
    }
    parts.push(JSON.stringify({ t: 'ready', scene: row ? id : null }));
    for (const ws of targets) for (const part of parts) try { ws.send(part); } catch {}
  }

  receive(ws: WebSocket, raw: string): void {
    const at = ws.deserializeAttachment() as Attachment | null;
    if (!at) return;
    let m: Message;
    try { m = JSON.parse(raw); } catch { return; }
    const gm = at.player.role === 'GM';
    switch (m.t) {
      case 'op': return this.op(ws, at, m);
      case 'meta': return this.meta(ws, m);
      case 'player': {
        const player: Player = { ...at.player, ...m.player, id: at.player.id, connectionId: at.player.connectionId, role: at.player.role };
        player.name = String(player.name).trim().slice(0, 24) || at.player.name;
        if (player.name !== at.player.name || player.color !== at.player.color) this.sql.exec('UPDATE members SET name = ?, color = ? WHERE uid = ?', player.name, String(player.color), at.uid);
        try { ws.serializeAttachment({ uid: at.uid, player } satisfies Attachment); }
        catch { ws.serializeAttachment({ uid: at.uid, player: { ...player, metadata: {}, selection: undefined } } satisfies Attachment); }
        return this.relay({ t: 'player', player }, ws);
      }
      case 'cast': return this.relay({ t: 'cast', name: m.name, data: m.data, from: at.player.connectionId }, ws);
      case 'live': return this.relay({ t: 'live', id: m.id, items: m.items, scene: m.scene }, ws);
      case 'view': return gm ? this.relay({ t: 'view', view: m.view }, ws) : undefined;
    }
    if (gm) this.manage(ws, m);
  }

  private op(ws: WebSocket, at: Attachment, m: Message): void {
    const items = this.load(), op = m.op as ItemOp;
    if (m.scene !== this.scene || !this.scene) return this.send(ws, { t: 'ack', n: m.n });
    if (op.k === 'update') { op.by = at.uid; op.at = new Date().toISOString(); }
    if (op.k === 'add') {
      if (!Array.isArray(op.items) || items.size + op.items.length > MAX_ITEMS) return this.send(ws, { t: 'error', n: m.n, message: '这个场景的物件太多了' });
      if (op.items.some(i => typeof i?.id !== 'string' || JSON.stringify(i).length > MAX_ITEM)) return this.send(ws, { t: 'error', n: m.n, message: '物件太大，无法保存' });
    }
    const { changed, removed } = applyItemOp(items, op);
    this.ctx.storage.transactionSync(() => {
      for (const id of changed) this.sql.exec('INSERT OR REPLACE INTO items VALUES (?, ?, ?)', this.scene, id, JSON.stringify(items.get(id)));
      for (const id of removed) this.sql.exec('DELETE FROM items WHERE scene = ? AND id = ?', this.scene, id);
    });
    this.send(ws, { t: 'ack', n: m.n });
    this.relay({ t: 'op', op, scene: this.scene }, ws);
  }

  private meta(ws: WebSocket, m: Message): void {
    const scope = m.scope === 'room' ? 'room' : this.active, update = m.update as MetaUpdate;
    if (scope !== 'room' && m.scene !== scope) return this.send(ws, { t: 'ack', n: m.n });
    // 房间密钥只由服务端写入，导入其他房间的数据时不得覆盖
    if (scope === 'room') { delete update.set[ROOM_KEY]; update.unset = update.unset.filter(k => k !== ROOM_KEY); }
    this.ctx.storage.transactionSync(() => {
      for (const [key, value] of Object.entries(update.set)) this.sql.exec('INSERT OR REPLACE INTO metadata VALUES (?, ?, ?)', scope, key, JSON.stringify(value));
      for (const key of update.unset) this.sql.exec('DELETE FROM metadata WHERE scope = ? AND key = ?', scope, key);
    });
    this.send(ws, { t: 'ack', n: m.n });
    this.relay({ t: 'meta', scope: m.scope, update, scene: m.scene }, ws);
  }

  private manage(ws: WebSocket, m: Message): void {
    const everyone = this.ctx.getWebSockets();
    switch (m.t) {
      case 'grid': case 'fog': {
        const row = this.rows<{ grid: string; fog: string }>('SELECT grid, fog FROM scenes WHERE id = ?', m.scene)[0];
        if (!row) return;
        const value: Grid | Fog = { ...JSON.parse(row[m.t as 'grid' | 'fog']), ...m.value };
        this.sql.exec(`UPDATE scenes SET ${m.t} = ? WHERE id = ?`, JSON.stringify(value), m.scene);
        return this.relay({ t: m.t, value, scene: m.scene });
      }
      case 'scene.add':
        if (this.scenes().length >= MAX_SCENES) return this.send(ws, { t: 'error', message: '场景数量已达上限' });
        this.addScene(String(m.name ?? ''));
        this.relay({ t: 'scenes', scenes: this.scenes() });
        return this.sendScene(everyone);
      case 'scene.open':
        if (m.id === this.active || !this.scenes().some(s => s.id === m.id)) return;
        this.sql.exec("INSERT OR REPLACE INTO meta VALUES ('scene', ?)", m.id);
        return this.sendScene(everyone);
      case 'scene.rename':
        this.sql.exec('UPDATE scenes SET name = ? WHERE id = ?', String(m.name).trim().slice(0, 60) || '未命名', m.id);
        return this.relay({ t: 'scenes', scenes: this.scenes() });
      case 'scene.delete': {
        const left = this.scenes().filter(s => s.id !== m.id);
        if (!left.length) return this.send(ws, { t: 'error', message: '至少保留一个场景' });
        const current = m.id === this.active;
        this.ctx.storage.transactionSync(() => {
          this.sql.exec('DELETE FROM scenes WHERE id = ?', m.id);
          this.sql.exec('DELETE FROM items WHERE scene = ?', m.id);
          this.sql.exec('DELETE FROM metadata WHERE scope = ?', m.id);
          if (current) this.sql.exec("INSERT OR REPLACE INTO meta VALUES ('scene', ?)", left[0].id);
        });
        this.relay({ t: 'scenes', scenes: this.scenes() });
        return current ? this.sendScene(everyone) : undefined;
      }
      case 'role': {
        const role = m.role === 'GM' ? 'GM' : 'PLAYER';
        const owner = this.rows<{ value: string }>("SELECT value FROM meta WHERE key = 'owner'")[0]?.value;
        if (m.id === owner) return;
        this.sql.exec('UPDATE members SET gm = ? WHERE uid = ?', role === 'GM' ? 1 : 0, m.id);
        for (const s of this.sockets()) if (s.at.uid === m.id) {
          const player = { ...s.at.player, role } as Player;
          s.ws.serializeAttachment({ uid: s.at.uid, player } satisfies Attachment);
          this.relay({ t: 'player', player });
        }
        return;
      }
      case 'kick':
        for (const s of this.sockets()) if (s.at.uid === m.id && s.at.uid !== (ws.deserializeAttachment() as Attachment).uid) s.ws.close(4003, 'kicked');
    }
  }

  leave(ws: WebSocket): void {
    const at = ws.deserializeAttachment() as Attachment | null;
    if (at) this.relay({ t: 'leave', connectionId: at.player.connectionId }, ws);
  }
}
