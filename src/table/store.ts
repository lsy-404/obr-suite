import { ROOM_KEY, cloudSession } from "../session";
import { applyItemOp, applyMeta, DEFAULT_FOG, DEFAULT_GRID, type Fog, type Grid, type ItemOp, type MetaUpdate, type Player, type TableItem, type Update } from "./items";
import { boundsOf, setDpi, type Box, type View } from "./geometry";

export type Topic = "items" | "local" | "sceneMeta" | "roomMeta" | "ready" | "player" | "party" | "grid" | "fog" | "scenes" | "view" | "live" | "status";
type Live = { items: Update[]; remote: boolean };
export type Scope = "items" | "local";
const now = () => new Date().toISOString();
const strip = (value: Record<string, unknown>): { set: Record<string, unknown>; unset: string[] } => {
  const set: Record<string, unknown> = {}, unset: string[] = [];
  for (const [key, v] of Object.entries(value)) if (v === undefined) unset.push(key); else set[key] = v;
  return { set, unset };
};

/** Everything the client knows about the room, kept in step with the server. */
export class Store {
  me!: Player;
  name = "";
  peers = new Map<string, Player>();
  items = new Map<string, TableItem>();
  local = new Map<string, TableItem>();
  live = new Map<string, Live>();
  sceneMeta: Record<string, unknown> = {};
  roomMeta: Record<string, unknown> = {};
  grid: Grid = DEFAULT_GRID;
  fog: Fog = DEFAULT_FOG;
  scenes: { id: string; name: string }[] = [];
  scene = "";
  ready = false;
  online = false;
  view: View = { position: { x: 0, y: 0 }, scale: 1 };
  private ws: WebSocket | null = null;
  private listeners = new Map<Topic, Set<() => void>>();
  private n = 0;
  /** Values changed here that the server has not confirmed; older remote writes must not replace them. */
  private pending = new Map<number, string[]>();
  private held = new Map<string, number>();
  private queue: string[] = [];
  private undoStack: ItemOp[] = [];
  private retry = 0;
  private closed = false;
  private connection = crypto.randomUUID();

  constructor(readonly room: string, private guest: { id: string; name: string } | null, private onEnd: (reason: "gone" | "kicked" | "denied") => void, readonly toast: (text: string, variant?: string) => void) {}

  get gm(): boolean { return this.me?.role === "GM"; }
  on(topic: Topic, run: () => void): () => void {
    const set = this.listeners.get(topic) ?? new Set();
    this.listeners.set(topic, set.add(run));
    return () => set.delete(run);
  }
  emit(topic: Topic): void { for (const run of this.listeners.get(topic) ?? []) run(); }

  // ---------- connection ----------
  connect(): void {
    const token = cloudSession()?.token, query = new URLSearchParams({ connection: this.connection, ...(this.guest && !token && { name: this.guest.name }) });
    const ws = this.ws = new WebSocket(`${location.origin.replace("http", "ws")}/api/rooms/${this.room}/socket?${query}`, token ? ["table", token] : ["table", "guest", this.guest?.id ?? "none"]);
    let opened = false, beat = 0, answered = true;
    ws.onopen = () => {
      opened = true; this.retry = 0;
      beat = window.setInterval(() => { if (!answered) return ws.close(); answered = false; ws.send("ping"); }, 30_000);
    };
    ws.onmessage = event => { if (event.data === "pong") answered = true; else this.receive(JSON.parse(event.data)); };
    ws.onclose = async event => {
      clearInterval(beat);
      if (this.closed || this.ws !== ws) return;
      if (event.code === 4003 || event.code === 4004) return this.onEnd(event.code === 4003 ? "kicked" : "gone");
      this.online = false; this.emit("status");
      // 浏览器不暴露握手状态码，从未连上时用普通请求区分原因
      if (!opened && !this.me && this.retry >= 1) {
        const res = await fetch("/api/auth/me", { headers: token ? { Authorization: `Bearer ${token}` } : {} }).catch(() => null);
        if (res) return this.onEnd(res.ok || this.guest ? "gone" : "denied");
      }
      setTimeout(() => this.connect(), Math.min(10_000, 500 * 2 ** this.retry++));
    };
  }
  close(): void { this.closed = true; this.ws?.close(); }
  send(message: object): void {
    if (this.online) this.ws!.send(JSON.stringify(message));
  }
  /** Sends a change and protects its keys until the server confirms it. */
  private commit(message: Record<string, unknown>, keys: string[]): void {
    const n = ++this.n;
    this.pending.set(n, keys);
    for (const key of keys) this.held.set(key, (this.held.get(key) ?? 0) + 1);
    const text = JSON.stringify({ ...message, n });
    if (this.online) this.ws!.send(text); else this.queue.push(text);
  }
  private settle(n: number): void {
    for (const key of this.pending.get(n) ?? []) { const left = (this.held.get(key) ?? 1) - 1; if (left > 0) this.held.set(key, left); else this.held.delete(key); }
    this.pending.delete(n);
  }

  private receive(m: any): void {
    switch (m.t) {
      case "hello": {
        const { color, name, ...mine } = this.me ?? {};
        this.me = { ...m.player, ...(mine.metadata && { metadata: mine.metadata, syncView: mine.syncView }) };
        this.name = m.name; this.roomMeta = m.room; this.scenes = m.scenes;
        this.peers = new Map(m.peers.map((p: Player) => [p.connectionId, p]));
        for (const topic of ["roomMeta", "scenes", "player", "party"] as const) this.emit(topic);
        return;
      }
      case "scene":
        this.setReady(false);
        this.incoming = { scene: m.id, items: new Map() };
        this.nextScene = m;
        return;
      case "items": for (const item of m.items) this.incoming!.items.set(item.id, item); return;
      case "ready": {
        const same = this.scene === m.scene, next = this.incoming;
        if (!next) return;
        this.items = next.items; this.scene = next.scene; this.incoming = null;
        this.grid = this.nextScene.grid; this.fog = this.nextScene.fog; this.sceneMeta = this.nextScene.meta;
        setDpi(this.grid.dpi);
        if (!same) { this.local.clear(); this.undoStack = []; this.me.selection = undefined; }
        this.live.clear();
        this.pending.clear(); this.held.clear();
        const first = !this.online;
        this.online = true;
        // 断线期间的改动按原顺序补发，再以服务端回放为准
        for (const text of this.queue.splice(0)) { const q = JSON.parse(text); if (q.t === "op" && q.scene === this.scene) applyItemOp(this.items, q.op); else if (q.t === "meta") this.mergeMeta(q.scope, q.update); this.ws!.send(text); }
        if (first) this.send({ t: "player", player: this.me });
        if (!same) this.home();
        for (const topic of ["grid", "fog", "sceneMeta", "items", "local", "player", "scenes", "status"] as const) this.emit(topic);
        this.setReady(true);
        return;
      }
      case "ack": return this.settle(m.n);
      case "error": if (m.n) this.settle(m.n); return this.toast(m.message, "ERROR");
      case "op": if (m.scene === this.scene) { this.applyRemote(m.op); } return;
      case "meta": {
        if (m.scope !== "room" && m.scene !== this.scene) return;
        const free = (key: string) => !this.held.has(`${m.scope}:${key}`);
        this.mergeMeta(m.scope, { set: Object.fromEntries(Object.entries(m.update.set).filter(([k]) => free(k))), unset: m.update.unset.filter(free) });
        return this.emit(m.scope === "room" ? "roomMeta" : "sceneMeta");
      }
      case "join": this.peers.set(m.player.connectionId, m.player); return this.emit("party");
      case "leave":
        this.peers.delete(m.connectionId);
        for (const id of [...this.live.keys()]) if (id.startsWith(m.connectionId)) this.live.delete(id);
        this.emit("live");
        return this.emit("party");
      case "player":
        if (m.player.connectionId === this.me.connectionId) { this.me = { ...this.me, role: m.player.role }; this.emit("player"); this.emit("status"); }
        else { this.peers.set(m.player.connectionId, m.player); this.emit("party"); }
        return;
      case "cast": return this.onCast(m.name, m.data, m.from);
      case "live":
        if (m.items && m.scene === this.scene) this.live.set(m.id, { items: m.items, remote: true }); else this.live.delete(m.id);
        return this.emit("live");
      case "view": if (!this.gm) { this.view = this.fitView(m.view); this.emit("view"); } return;
      case "grid": if (m.scene === this.scene) { this.grid = m.value; setDpi(this.grid.dpi); this.emit("grid"); } return;
      case "fog": if (m.scene === this.scene) { this.fog = m.value; this.emit("fog"); } return;
      case "scenes": this.scenes = m.scenes; return this.emit("scenes");
    }
  }
  private incoming: { scene: string; items: Map<string, TableItem> } | null = null;
  private nextScene: any = null;
  onCast: (name: string, data: unknown, from: string) => void = () => {};
  private setReady(ready: boolean): void { if (this.ready !== ready) { this.ready = ready; this.emit("ready"); } }

  // ---------- items ----------
  private applyRemote(op: ItemOp): void {
    if (op.k === "update") {
      op.updates = op.updates.map(u => Object.fromEntries(Object.entries(u).filter(([k]) => k === "id" || k === "unset" || !this.held.has(`${u.id}:${k}`)))) as Update[];
      const ids = new Set(op.updates.map(u => u.id));
      for (const [id, live] of this.live) if (live.remote && live.items.some(i => ids.has(i.id))) this.live.delete(id);
    }
    this.apply("items", op);
  }
  private apply(scope: Scope, op: ItemOp): void {
    const map = this[scope], before = scope === "items" && this.local.size ? new Map(map) : null;
    const { changed, removed } = applyItemOp(map, op);
    if (before) {
      // 本地物件（血条、光源等）挂在共享物件上，跟随其移动和删除
      const parents = new Set<string>([...this.local.values()].flatMap(i => i.attachedTo ? [i.attachedTo] : []));
      let moved = false;
      for (const id of changed) if (parents.has(id) && before.has(id)) {
        const was = before.get(id)!, now = map.get(id)!;
        if (was.position !== now.position || was.rotation !== now.rotation || was.scale !== now.scale) {
          this.local.set(id, was);
          applyItemOp(this.local, { k: "update", updates: [{ id, position: now.position, rotation: now.rotation, scale: now.scale }], by: op.k === "update" ? op.by : this.me.id, at: now.lastModified });
          this.local.delete(id);
          moved = true;
        }
      }
      const orphans = [...this.local.values()].filter(i => i.attachedTo && removed.has(i.attachedTo) && !i.disableAttachmentBehavior?.includes("DELETE")).map(i => i.id);
      if (orphans.length) applyItemOp(this.local, { k: "delete", ids: orphans });
      if (moved || orphans.length) this.emit("local");
    }
    if (removed.size && this.me.selection?.some(id => removed.has(id))) this.select(this.me.selection.filter(id => !removed.has(id)));
    this.emit(scope);
  }
  change(scope: Scope, op: ItemOp, undoable = false): void {
    if (op.k === "update") op = { ...op, updates: op.updates.map(u => { const { set, unset } = strip(u); return { ...set, unset: [...(u.unset ?? []), ...unset] } as Update; }) };
    if (op.k === "add") op = { ...op, items: op.items.map(i => JSON.parse(JSON.stringify(i))) };
    if (undoable) this.remember(op);
    this.apply(scope, op);
    if (scope === "items") this.commit({ t: "op", scene: this.scene, op }, op.k === "update" ? op.updates.flatMap(u => [...Object.keys(u), ...u.unset ?? []].filter(k => k !== "id" && k !== "unset").map(k => `${u.id}:${k}`)) : []);
  }
  add(items: TableItem[], undoable = true): void { this.change("items", { k: "add", items }, undoable); }
  update(updates: Update[], undoable = true): void { if (updates.length) this.change("items", { k: "update", updates, by: this.me.id, at: now() }, undoable); }
  remove(ids: string[], undoable = true): void { if (ids.length) this.change("items", { k: "delete", ids }, undoable); }

  private remember(op: ItemOp): void {
    let back: ItemOp;
    if (op.k === "add") back = { k: "delete", ids: op.items.map(i => i.id) };
    else if (op.k === "delete") { const copy = new Map(this.items); const { removed } = applyItemOp(copy, op); back = { k: "add", items: [...removed].map(id => this.items.get(id)!) }; }
    else back = { k: "update", by: op.by, at: op.at, updates: op.updates.flatMap(u => { const item = this.items.get(u.id); return item ? [{ ...Object.fromEntries([...Object.keys(u), ...u.unset ?? []].filter(k => k !== "unset").map(k => [k, item[k]])), id: u.id }] : []; }) };
    this.undoStack.push(back);
    if (this.undoStack.length > 50) this.undoStack.shift();
  }
  get canUndo(): boolean { return this.undoStack.length > 0; }
  undo(): void { const op = this.undoStack.pop(); if (op) this.change("items", op.k === "update" ? { ...op, at: now() } : op); }

  /** Shows a change to everyone without saving it; pass null to end the preview. */
  preview(id: string, items: Update[] | null): void {
    const key = `${this.me.connectionId}/${id}`;
    if (items) this.live.set(key, { items, remote: false }); else this.live.delete(key);
    this.emit("live");
    this.sendLive(key, items);
  }
  private liveTimer = new Map<string, { at: number; timer: number }>();
  private sendLive(key: string, items: Update[] | null): void {
    const slot = this.liveTimer.get(key) ?? { at: 0, timer: 0 }, send = () => { slot.at = performance.now(); this.send({ t: "live", scene: this.scene, id: key, items: this.live.get(key)?.items ?? null }); };
    clearTimeout(slot.timer);
    if (!items) { this.liveTimer.delete(key); return send(); }
    this.liveTimer.set(key, slot);
    const wait = 60 - (performance.now() - slot.at);
    if (wait <= 0) send(); else slot.timer = window.setTimeout(send, wait);
  }
  /** Shared and local items with running previews applied. */
  shown(): Map<string, TableItem> {
    const all = new Map([...this.items, ...this.local]);
    for (const { items } of this.live.values()) {
      for (const item of items) if (!all.has(item.id) && item.type && item.position) all.set(item.id, item as TableItem);
      applyItemOp(all, { k: "update", updates: items, by: "", at: "" });
    }
    return all;
  }

  // ---------- metadata, player, view ----------
  private mergeMeta(scope: string, update: MetaUpdate): void {
    if (scope === "room") this.roomMeta = applyMeta(this.roomMeta, update); else this.sceneMeta = applyMeta(this.sceneMeta, update);
  }
  setMeta(scope: "scene" | "room", value: Record<string, unknown>): void {
    const { [ROOM_KEY]: _key, ...rest } = value, update = strip(rest);
    this.mergeMeta(scope, update);
    this.commit({ t: "meta", scope, scene: this.scene, update }, [...Object.keys(update.set), ...update.unset].map(k => `${scope}:${k}`));
    this.emit(scope === "room" ? "roomMeta" : "sceneMeta");
  }
  setMe(patch: Partial<Player>): void {
    this.me = { ...this.me, ...patch };
    this.send({ t: "player", player: patch });
    this.emit("player");
  }
  select(ids: string[]): void {
    const next = ids.filter(id => this.items.has(id));
    if (next.length === (this.me.selection?.length ?? 0) && next.every((id, i) => id === this.me.selection![i])) return;
    this.me = { ...this.me, selection: next.length ? next : undefined };
    this.send({ t: "player", player: { selection: next } });
    this.emit("player");
  }
  setView(view: View): void { this.view = { position: view.position, scale: Math.max(0.03, Math.min(6, view.scale)) }; this.emit("view"); if (this.gm && this.me.syncView) this.shareView(); }
  private sharing = 0;
  private shareView(): void {
    if (this.sharing) return;
    this.sharing = window.setTimeout(() => { this.sharing = 0; const { position: p, scale } = this.view; this.send({ t: "view", view: { x: (innerWidth / 2 - p.x) / scale, y: (innerHeight / 2 - p.y) / scale, width: innerWidth / scale, height: innerHeight / scale } }); }, 80);
  }
  private fitView(v: { x: number; y: number; width: number; height: number }): View {
    const scale = Math.min(innerWidth / v.width, innerHeight / v.height);
    return { scale, position: { x: innerWidth / 2 - v.x * scale, y: innerHeight / 2 - v.y * scale } };
  }
  showBox(box: Box, pad = 0): void {
    if (!box.width || !box.height) return;
    const scale = Math.min((innerWidth - 2 * pad) / box.width, (innerHeight - 2 * pad) / box.height);
    this.setView({ scale, position: { x: innerWidth / 2 - box.center.x * scale, y: innerHeight / 2 - box.center.y * scale } });
  }
  home(): void {
    const maps = [...this.items.values()].filter(i => i.layer === "MAP"), all = maps.length ? maps : [...this.items.values()];
    if (all.length) this.showBox(boundsOf(all), 60);
    else this.setView({ scale: 0.5, position: { x: innerWidth / 2, y: innerHeight / 2 } });
  }
  toScreen = (p: { x: number; y: number }) => ({ x: p.x * this.view.scale + this.view.position.x, y: p.y * this.view.scale + this.view.position.y });
  toWorld = (p: { x: number; y: number }) => ({ x: (p.x - this.view.position.x) / this.view.scale, y: (p.y - this.view.position.y) / this.view.scale });
}
