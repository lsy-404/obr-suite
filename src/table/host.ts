import { withAttachments, type Player, type TableItem, type Update } from "./items";
import { boundsOf, hit, type Box } from "./geometry";
import type { Scope, Store, Topic } from "./store";
import type { FileRow } from "./files";
import { imageFields } from "./build";
import { FOG, MOVE, NATIVE_MODES } from "./tools";

// The page side of the Owlbear Rodeo SDK protocol, so the suite's modules run on this site unchanged.
interface Frame { el: HTMLIFrameElement; win: Window | null; ref: string; id: string; subs: Map<string, number> }
interface Registered { data: any; frame: Frame }
interface Pane { key: string; kind: "popover" | "modal" | "action"; data: any; box: HTMLElement; backdrop?: HTMLElement; frame: Frame }

const ORIGIN: Record<string, number> = { LEFT: 0, CENTER: 0.5, RIGHT: 1, TOP: 0, BOTTOM: 1 };
const LAYER_PERMISSIONS = ["MAP", "PROP", "MOUNT", "CHARACTER", "ATTACHMENT", "NOTE", "DRAWING", "RULER", "POINTER", "TEXT"].flatMap(l => [`${l}_CREATE`, `${l}_UPDATE`, `${l}_DELETE`]);
const uid = () => crypto.randomUUID();
const theme = {
  mode: "DARK", primary: { main: "#e0b65c", light: "#f2d594", dark: "#a67c2e", contrastText: "#1a1510" }, secondary: { main: "#9db7d5", light: "#c5d6ea", dark: "#6683a5", contrastText: "#10151c" },
  background: { default: "#14110d", paper: "#211b14" }, text: { primary: "#f3ead8", secondary: "#f3ead8b3", disabled: "#f3ead880" },
};
const SUBSCRIPTIONS: Record<string, string> = {
  OBR_SCENE_ITEMS: "items", OBR_SCENE_LOCAL: "local", OBR_SCENE_METADATA: "sceneMeta", OBR_ROOM_METADATA: "roomMeta", OBR_SCENE_READY: "ready", OBR_PLAYER: "player", OBR_PARTY: "party",
  OBR_SCENE_GRID: "grid", OBR_SCENE_FOG: "fog", OBR_THEME: "theme", OBR_TOOL_ACTIVE: "tool", OBR_TOOL_MODE_ACTIVE: "mode", OBR_ROOM_PERMISSIONS: "permissions", OBR_ACTION_IS_OPEN: "action",
};
const UNSUBSCRIBE: Record<string, string> = { OBR_METADATA_ROOM_UNSUBSCRIBE: "roomMeta", OBR_PERMISSIONS_ROOM_UNSUBSCRIBE: "permissions", OBR_IS_OPEN_ACTION_UNSUBSCRIBE: "action" };

export interface HostUi {
  toolsChanged(): void;
  pickImages(multiple: boolean, type?: string): Promise<FileRow[]>;
  upload(files: { blob: Blob; name: string; type: string }[]): Promise<FileRow[]>;
}

export class Host {
  readonly menus = new Map<string, Registered>();
  readonly tools = new Map<string, Registered>();
  readonly modes = new Map<string, Registered>();
  readonly actions = new Map<string, Registered>();
  activeTool = MOVE;
  activeMode: string | null = null;
  action: any = {};
  private frames = new Map<Window, Frame>();
  private panes = new Map<string, Pane>();
  private toolMeta: Record<string, Record<string, unknown>> = {};
  private interactions = new Map<string, { state: any[]; many: boolean }>();
  private layer = document.getElementById("panes")!;
  private handlers: Record<string, (d: any, f: Frame) => unknown>;

  constructor(private store: Store, private ui: HostUi) {
    this.handlers = this.createHandlers();
    addEventListener("message", event => void this.receive(event));
    addEventListener("resize", () => this.layout());
    const relay = (topic: Topic, id: string, data: () => unknown) => store.on(topic, () => this.emit(topic, id, data()));
    relay("items", "OBR_SCENE_ITEMS_EVENT_CHANGE", () => ({ items: [...store.items.values()] }));
    relay("local", "OBR_SCENE_LOCAL_EVENT_CHANGE", () => ({ items: [...store.local.values()] }));
    relay("sceneMeta", "OBR_SCENE_METADATA_EVENT_CHANGE", () => ({ metadata: store.sceneMeta }));
    relay("roomMeta", "OBR_ROOM_METADATA_EVENT_CHANGE", () => ({ metadata: store.roomMeta }));
    relay("ready", "OBR_SCENE_EVENT_READY_CHANGE", () => ({ ready: store.ready }));
    relay("player", "OBR_PLAYER_EVENT_CHANGE", () => ({ player: store.me }));
    relay("party", "OBR_PARTY_EVENT_CHANGE", () => ({ players: [...store.peers.values()] }));
    relay("grid", "OBR_SCENE_GRID_EVENT_CHANGE", () => ({ grid: this.grid() }));
    relay("fog", "OBR_SCENE_FOG_EVENT_CHANGE", () => ({ fog: this.fog() }));
    store.onCast = (name, data, from) => this.deliver(name, data, from);
  }
  async start(): Promise<void> {
    const manifest = await (await fetch("/suite/manifest.json")).json();
    this.action = { title: manifest.action.title, icon: manifest.action.icon, url: manifest.action.popover, width: manifest.action.width, height: manifest.action.height };
    const background = this.frame(manifest.background_url, "background");
    background.el.hidden = true;
    document.body.append(background.el);
    this.ui.toolsChanged();
  }

  // ---------- frames ----------
  private emit(topic: string, id: string, data: unknown): void { for (const f of this.frames.values()) if ((f.subs.get(topic) ?? 0) > 0) this.post(f, id, data); }
  private post(f: Frame, id: string, data: unknown): void { f.win?.postMessage({ id, data }, location.origin); }
  private deliver(name: string, data: unknown, connectionId: string): void { this.emit(`cast:${name}`, `OBR_BROADCAST_MESSAGE_${name}`, { data, connectionId }); }
  private frame(url: string, id: string): Frame {
    const at = new URL(url, location.origin);
    if (at.origin !== location.origin) throw new Error("只能打开本站页面");
    at.searchParams.set("obrref", btoa(`${location.origin} ${this.store.room}`));
    const el = document.createElement("iframe"), f: Frame = { el, win: null, ref: uid(), id, subs: new Map() };
    el.allow = "autoplay; clipboard-read; clipboard-write; fullscreen";
    el.addEventListener("load", () => {
      if (!el.contentWindow) return;
      if (f.win) this.forget(f);
      f.win = el.contentWindow; f.subs.clear();
      this.frames.set(f.win, f);
      this.post(f, "OBR_READY", { ref: f.ref, userId: this.store.me.id });
    });
    el.src = at.href;
    return f;
  }
  private forget(f: Frame): void {
    if (f.win) this.frames.delete(f.win);
    for (const map of [this.menus, this.tools, this.modes, this.actions]) for (const [id, r] of map) if (r.frame === f) map.delete(id);
  }
  private drop(f: Frame): void { this.forget(f); f.el.remove(); }
  /** An embedded page inside the context menu. */
  embed(r: Registered, id: string): { el: HTMLIFrameElement; close(): void } {
    const f = this.frame(r.data.embed.url, id);
    f.el.style.height = `${r.data.embed.height ?? 60}px`;
    return { el: f.el, close: () => this.drop(f) };
  }

  // ---------- panes ----------
  private layout(): void { for (const p of this.panes.values()) this.place(p); }
  private place({ kind, data: d, box }: Pane): void {
    const set = (left: number, top: number, width: number, height: number): void => { Object.assign(box.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` }); };
    if (kind === "modal") {
      const width = d.fullScreen ? innerWidth : Math.min(d.width ?? 600, innerWidth - 16), height = d.fullScreen ? innerHeight : Math.min(d.height ?? 500, innerHeight - 16);
      return set((innerWidth - width) / 2, (innerHeight - height) / 2, width, height);
    }
    const width = Math.min(d.width ?? 300, innerWidth), height = Math.min(d.height ?? 400, innerHeight), to = d.transformOrigin ?? { horizontal: "LEFT", vertical: "TOP" };
    let anchor = d.anchorPosition;
    if (d.anchorReference !== "POSITION") {
      const r = d.anchorElementId && document.getElementById(d.anchorElementId)?.getBoundingClientRect(), from = d.anchorOrigin ?? { horizontal: "CENTER", vertical: "BOTTOM" };
      anchor = r ? { left: r.left + r.width * ORIGIN[from.horizontal], top: r.top + r.height * ORIGIN[from.vertical] } : null;
    }
    anchor ??= { left: (innerWidth - width) / 2, top: (innerHeight - height) / 2 };
    const m = d.marginThreshold ?? 5, clamp = (v: number, room: number) => Math.max(Math.min(m, room / 2), Math.min(v, room - m));
    set(clamp(anchor.left - width * ORIGIN[to.horizontal], innerWidth - width), clamp(anchor.top - height * ORIGIN[to.vertical], innerHeight - height), width, height);
  }
  private open(kind: Pane["kind"], data: any): void {
    const key = `${kind}:${data.id}`, old = this.panes.get(key);
    if (old?.data.url === data.url) { old!.data = data; return this.place(old!); }
    if (old) this.close(kind, data.id);
    const box = document.createElement("div"), pane: Pane = { key, kind, data, box, frame: this.frame(data.url, data.id) };
    box.className = `pane ${kind}${data.hidePaper ? "" : " paper"}`;
    if (data.disablePointerEvents) box.style.pointerEvents = "none";
    if (kind === "modal" && !data.hideBackdrop && !data.hidePaper) { pane.backdrop = document.createElement("div"); pane.backdrop.className = "backdrop"; pane.backdrop.onclick = () => this.close(kind, data.id); this.layer.append(pane.backdrop); }
    this.panes.set(key, pane);
    this.place(pane);
    box.append(pane.frame.el);
    this.layer.append(box);
    if (kind === "action") this.actionChanged();
  }
  private close(kind: Pane["kind"], id: string): void {
    const p = this.panes.get(`${kind}:${id}`);
    if (!p) return;
    this.panes.delete(p.key); this.drop(p.frame); p.box.remove(); p.backdrop?.remove();
    if (kind === "action") this.actionChanged();
  }
  private actionChanged(): void { this.emit("action", "OBR_ACTION_IS_OPEN_EVENT_CHANGE", { isOpen: this.actionOpen }); this.ui.toolsChanged(); }
  get actionOpen(): boolean { return this.panes.has("action:action"); }
  toggleAction(): void {
    if (this.actionOpen) return this.close("action", "action");
    this.open("action", { id: "action", url: this.action.url, width: this.action.width, height: this.action.height, anchorElementId: "action-button", anchorOrigin: { horizontal: "LEFT", vertical: "BOTTOM" } });
  }
  /** Opens one of the suite's own pages as a dialog. */
  openPage(id: string, url: string, width: number, height: number): void { this.open("modal", { id, url, width, height }); }
  clickAway(): void { for (const p of [...this.panes.values()]) if (p.kind !== "modal" && !p.data.disableClickAway) this.close(p.kind, p.data.id); }

  // ---------- tools ----------
  private matches(filter: any, list: TableItem[]): boolean {
    const get = (o: any, k: any) => (Array.isArray(k) ? k : [k]).reduce((v: any, p: any) => v?.[p], o);
    const test = (o: unknown, conditions: any[]) => conditions.reduce((acc, c, i) => { const v = get(o, c.key), ok = c.operator === "!=" ? v !== c.value : v === c.value; return !i ? ok : conditions[i - 1].coordinator === "||" ? acc || ok : acc && ok; }, true);
    return !(filter?.roles && !filter.roles.includes(this.store.me.role) || filter?.min != null && list.length < filter.min || filter?.max != null && list.length > filter.max
      || filter?.activeTools && !filter.activeTools.includes(this.activeTool) || filter?.activeModes && !filter.activeModes.includes(this.activeMode)
      || filter?.every && !list.every(i => test(i, filter.every)) || filter?.some && !list.some(i => test(i, filter.some)) || filter?.metadata && !test(this.toolMeta[this.activeTool] ?? {}, filter.metadata));
  }
  icon(r: Registered, list: TableItem[] = [], ignoreMode = false): { icon: string; label: string } | undefined {
    if (r.data.disabled && this.matches(r.data.disabled, list)) return;
    return r.data.icons.find((i: any) => this.matches(ignoreMode ? { ...i.filter, activeModes: undefined } : i.filter, list));
  }
  modesOf(): [string, Registered][] { return [...this.modes].filter(([, r]) => this.icon(r, [], true)); }
  private context() { return { activeTool: this.activeTool, activeMode: this.activeMode ?? undefined, metadata: this.toolMeta[this.activeTool] ?? {} }; }
  modeEvent(type: string, event?: unknown): boolean {
    const r = this.activeMode ? this.modes.get(this.activeMode) : undefined;
    if (r) this.post(r.frame, `OBR_TOOL_MODE_EVENT_${type}`, { id: this.activeMode, context: this.context(), ...(event !== undefined && { event }) });
    return !!r;
  }
  clickTool(id: string, elementId: string): void { this.post(this.tools.get(id)!.frame, "OBR_TOOL_EVENT_CLICK", { id, context: this.context(), elementId }); }
  clickMode(id: string, elementId: string): void { this.post(this.modes.get(id)!.frame, "OBR_TOOL_MODE_EVENT_CLICK", { id, context: this.context(), elementId }); }
  clickAction(id: string, elementId: string): void { this.post(this.actions.get(id)!.frame, "OBR_TOOL_ACTION_EVENT_CLICK", { id, context: this.context(), elementId }); }
  clickMenu(id: string, list: TableItem[], elementId: string): void { this.post(this.menus.get(id)!.frame, "OBR_CONTEXT_MENU_EVENT_CLICK", { id, context: { items: list, selectionBounds: boundsOf(list) }, elementId }); }
  setTool(id: string): void {
    if (id !== this.activeTool) {
      this.modeEvent("DEACTIVATE");
      this.activeMode = null; this.activeTool = id;
      this.emit("tool", "OBR_TOOL_ACTIVE_EVENT_CHANGE", { id });
      const wanted = this.tools.get(id)?.data.defaultMode;
      this.setMode(NATIVE_MODES[id]?.[0].id ?? (this.modes.has(wanted) ? wanted : this.tools.has(id) ? this.modesOf()[0]?.[0] ?? null : null));
    }
    this.ui.toolsChanged();
  }
  setMode(id: string | null): void {
    if (id !== this.activeMode) {
      this.modeEvent("DEACTIVATE");
      this.activeMode = id;
      this.modeEvent("ACTIVATE");
      this.emit("mode", "OBR_TOOL_MODE_ACTIVE_EVENT_CHANGE", { id });
    }
    this.ui.toolsChanged();
  }
  /** A registered mode takes every drag unless its own filter lets some through. */
  preventsDrag(target?: TableItem): boolean {
    const mode = this.activeMode ? this.modes.get(this.activeMode) : undefined, p = mode?.data.preventDrag;
    return !!mode && !p || !!p && this.matches({ ...p, activeModes: undefined }, []) && (!p.target || !!target && this.matches({ every: p.target }, [target]));
  }
  cursor(target?: TableItem, dragging = false): string | undefined {
    const list = this.activeMode ? this.modes.get(this.activeMode)?.data.cursors as any[] | undefined : undefined;
    return list?.find(c => this.matches({ ...c.filter, activeModes: undefined }, []) && (c.filter?.dragging === undefined || c.filter.dragging === dragging) && (!c.filter?.target || !!target && this.matches({ every: c.filter.target }, [target])))?.cursor;
  }
  target(world: { x: number; y: number }): TableItem | undefined {
    const fog = this.activeTool === FOG;
    return hit(this.store.shown(), world, this.store.gm, this.store.view.scale, i => fog || i.layer !== "FOG");
  }
  pointer(world: { x: number; y: number }, e: MouseEvent | PointerEvent) {
    return { pointerPosition: world, target: this.target(world), transformer: false, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey };
  }

  // ---------- grid ----------
  scale() {
    const raw = this.store.grid.scale, m = /^\s*([\d.]+)\s*(.*)$/.exec(raw), n = m?.[1] ?? "5";
    return { raw, parsed: { multiplier: Number(n) || 5, unit: m?.[2] ?? "", digits: n.split(".")[1]?.length ?? 0 } };
  }
  private grid() { const g = this.store.grid; return { dpi: g.dpi, type: g.type, measurement: g.measurement, scale: g.scale, style: { lineType: g.lineType, lineOpacity: g.opacity, lineColor: g.color, lineWidth: g.width } }; }
  private fog() { const f = this.store.fog; return { filled: f.filled, style: { color: f.color, strokeWidth: f.strokeWidth } }; }
  snap(p: { x: number; y: number }, sensitivity = 1, corners = true, center = true): { x: number; y: number } {
    const dpi = this.store.grid.dpi, near = (off: number) => ({ x: Math.round((p.x - off) / dpi) * dpi + off, y: Math.round((p.y - off) / dpi) * dpi + off });
    const best = [corners && near(0), center && near(dpi / 2)].filter((q): q is { x: number; y: number } => !!q).sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y))[0];
    const k = Math.min(1, sensitivity);
    return best ? { x: p.x + (best.x - p.x) * k, y: p.y + (best.y - p.y) * k } : p;
  }
  distance(a: { x: number; y: number }, b: { x: number; y: number }): number {
    const { dpi, measurement } = this.store.grid, x = Math.abs(a.x - b.x) / dpi, y = Math.abs(a.y - b.y) / dpi;
    if (measurement === "EUCLIDEAN") return Math.hypot(x, y);
    const p = Math.round(x), q = Math.round(y);
    return measurement === "MANHATTAN" ? p + q : measurement === "ALTERNATING" ? Math.max(p, q) + Math.floor(Math.min(p, q) / 2) : Math.max(p, q);
  }

  // ---------- protocol ----------
  private async receive(event: MessageEvent): Promise<void> {
    const f = this.frames.get(event.source as Window), m = event.data;
    if (!f || event.origin !== location.origin || m?.ref !== f.ref || typeof m.id !== "string") return;
    const reply = (kind: string, data: unknown) => { if (m.nonce) f.win?.postMessage({ id: `${m.id}_${kind}${m.nonce}`, data }, location.origin); };
    const count = (topic: string, n: number) => f.subs.set(topic, Math.max(0, (f.subs.get(topic) ?? 0) + n));
    if (UNSUBSCRIBE[m.id]) return void count(UNSUBSCRIBE[m.id], -1);
    const sub = /^(.*)_(SUBSCRIBE|UNSUBSCRIBE)$/.exec(m.id);
    if (sub && SUBSCRIPTIONS[sub[1]]) return void count(SUBSCRIPTIONS[sub[1]], sub[2] === "SUBSCRIBE" ? 1 : -1);
    if (m.id === "OBR_BROADCAST_SUBSCRIBE") return void count(`cast:${m.data.channel}`, 1);
    if (m.id === "OBR_BROADCAST_UNSUBSCRIBE") return void count(`cast:${m.data.channel}`, -1);
    const run = this.handlers[m.id];
    if (!run) { console.warn("[table] unsupported", m.id); return reply("ERROR", { error: { name: "Unsupported", message: m.id } }); }
    try { reply("RESPONSE", await run(m.data ?? {}, f) ?? {}); }
    catch (error) { console.warn("[table]", m.id, error); reply("ERROR", { error: { name: "Error", message: error instanceof Error ? error.message : String(error) } }); }
  }

  private image(file: FileRow) {
    return { ...imageFields(file, this.store.grid.dpi), name: file.name, visible: true, locked: file.type === "MAP", rotation: 0, scale: { x: 1, y: 1 }, type: file.type };
  }

  private createHandlers(): Record<string, (d: any, f: Frame) => unknown> {
    const { store } = this;
    const itemApi = (prefix: string, scope: Scope): Record<string, (d: any) => unknown> => ({
      [`${prefix}_GET_ITEMS`]: d => ({ items: d.ids.map((id: string) => store[scope].get(id)).filter(Boolean) }),
      [`${prefix}_GET_ALL_ITEMS`]: () => ({ items: [...store[scope].values()] }),
      [`${prefix}_ADD_ITEMS`]: async d => { this.needScene(); if (scope === "items") await this.hostImages(d.items); store.change(scope, { k: "add", items: d.items }); },
      [`${prefix}_UPDATE_ITEMS`]: d => { this.needScene(); store.change(scope, { k: "update", updates: d.updates as Update[], by: store.me.id, at: new Date().toISOString() }); },
      [`${prefix}_DELETE_ITEMS`]: d => { this.needScene(); store.change(scope, { k: "delete", ids: d.ids }); },
      [`${prefix}_GET_ITEM_ATTACHMENTS`]: d => ({ items: withAttachments(store[scope], d.ids) }),
      [`${prefix}_GET_ITEM_BOUNDS`]: d => ({ bounds: boundsOf(d.ids.map((id: string) => store[scope].get(id)).filter(Boolean)) }),
    });
    const register = (map: Map<string, Registered>) => (d: any, f: Frame) => { map.set(d.id, { data: d, frame: f }); if (d.defaultMetadata) this.toolMeta[d.id] ??= d.defaultMetadata; this.ui.toolsChanged(); };
    const unregister = (map: Map<string, Registered>) => (d: any) => { map.delete(d.id); this.ui.toolsChanged(); };
    const size = (key: string) => ({ get: (d: any) => ({ [key]: this.panes.get(`popover:${d.id}`)?.data[key] }), set: (d: any) => { const p = this.panes.get(`popover:${d.id}`); if (p) { p.data = { ...p.data, [key]: d[key] }; this.place(p); } } });
    const actionField = (name: string, key: string) => ({
      [`OBR_ACTION_GET_${name}`]: () => ({ [key]: this.action[key] }),
      [`OBR_ACTION_SET_${name}`]: (d: any) => { this.action[key] = d[key]; const p = this.panes.get("action:action"); if (p && (key === "width" || key === "height")) { p.data = { ...p.data, [key]: d[key] }; this.place(p); } this.ui.toolsChanged(); },
    });
    const gridField = (name: string, key: string, field: string) => ({
      [`OBR_SCENE_GRID_GET_${name}`]: () => ({ [key]: (store.grid as any)[field] }),
      [`OBR_SCENE_GRID_SET_${name}`]: (d: any) => store.send({ t: "grid", scene: store.scene, value: { [field]: d[key] } }),
    });
    const fogField = (name: string, key: "color" | "filled" | "strokeWidth") => ({
      [`OBR_SCENE_FOG_GET_${name}`]: () => ({ [key]: store.fog[key] }),
      [`OBR_SCENE_FOG_SET_${name}`]: (d: any) => store.send({ t: "fog", scene: store.scene, value: { [key]: d[key] } }),
    });
    const width = size("width"), height = size("height");
    const me = (key: keyof Player) => () => ({ [key]: store.me[key] });
    return {
      ...itemApi("OBR_SCENE_ITEMS", "items"), ...itemApi("OBR_SCENE_LOCAL", "local"),
      OBR_SCENE_IS_READY: () => ({ ready: store.ready }),
      OBR_SCENE_GET_METADATA: () => ({ metadata: store.sceneMeta }), OBR_SCENE_SET_METADATA: d => { this.needScene(); store.setMeta("scene", d.update); },
      OBR_ROOM_GET_METADATA: () => ({ metadata: store.roomMeta }), OBR_ROOM_SET_METADATA: d => store.setMeta("room", d.update),
      OBR_ROOM_GET_PERMISSIONS: () => ({ permissions: [...LAYER_PERMISSIONS, "CHARACTER_OWNER_ONLY"] }),
      OBR_SCENE_HISTORY_CAN_UNDO: () => ({ canUndo: store.canUndo }), OBR_SCENE_HISTORY_CAN_REDO: () => ({ canRedo: false }), OBR_SCENE_HISTORY_UNDO: () => store.undo(), OBR_SCENE_HISTORY_REDO: () => {},

      OBR_PLAYER_GET_ID: me("id"), OBR_PLAYER_GET_CONNECTION_ID: me("connectionId"), OBR_PLAYER_GET_NAME: me("name"), OBR_PLAYER_GET_COLOR: me("color"), OBR_PLAYER_GET_ROLE: me("role"),
      OBR_PLAYER_GET_METADATA: me("metadata"), OBR_PLAYER_GET_SYNC_VIEW: me("syncView"), OBR_PLAYER_GET_SELECTION: me("selection"),
      OBR_PLAYER_SET_NAME: d => store.setMe({ name: d.name }), OBR_PLAYER_SET_COLOR: d => store.setMe({ color: d.color }), OBR_PLAYER_SET_SYNC_VIEW: d => store.setMe({ syncView: d.syncView }),
      OBR_PLAYER_SET_METADATA: d => { const metadata = { ...store.me.metadata, ...d.update }; for (const key of Object.keys(metadata)) if (metadata[key] === undefined) delete metadata[key]; store.setMe({ metadata }); },
      OBR_PLAYER_SELECT: d => store.select(d.replace || !d.items ? d.items ?? [] : [...new Set([...store.me.selection ?? [], ...d.items])]),
      OBR_PLAYER_DESELECT: d => store.select(d.items ? (store.me.selection ?? []).filter(id => !d.items.includes(id)) : []),
      OBR_PARTY_GET_PLAYERS: () => ({ players: [...store.peers.values()] }),

      OBR_BROADCAST_SEND_MESSAGE: d => {
        const to = d.options?.destination ?? "REMOTE";
        if (to !== "REMOTE") this.deliver(d.channel, d.data, store.me.connectionId);
        if (to !== "LOCAL") store.send({ t: "cast", name: d.channel, data: d.data });
      },

      ...gridField("DPI", "dpi", "dpi"), ...gridField("TYPE", "type", "type"), ...gridField("MEASUREMENT", "measurement", "measurement"), ...gridField("COLOR", "color", "color"),
      ...gridField("OPACITY", "opacity", "opacity"), ...gridField("LINE_TYPE", "lineType", "lineType"), ...gridField("LINE_WIDTH", "lineWidth", "width"), ...gridField("SCALE", "scale", "scale"),
      OBR_SCENE_GRID_GET_SCALE: () => this.scale(),
      OBR_SCENE_GRID_SNAP_POSITION: d => ({ position: this.snap(d.position, d.snappingSensitivity, d.useCorners, d.useCenter) }),
      OBR_SCENE_GRID_GET_DISTANCE: d => ({ distance: this.distance(d.from, d.to) }),
      ...fogField("COLOR", "color"), ...fogField("FILLED", "filled"), ...fogField("STROKE_WIDTH", "strokeWidth"),

      OBR_VIEWPORT_GET_WIDTH: () => ({ width: innerWidth }), OBR_VIEWPORT_GET_HEIGHT: () => ({ height: innerHeight }), OBR_VIEWPORT_GET_POSITION: () => ({ position: store.view.position }), OBR_VIEWPORT_GET_SCALE: () => ({ scale: store.view.scale }),
      OBR_VIEWPORT_SET_POSITION: d => store.setView({ ...store.view, position: d.position }), OBR_VIEWPORT_SET_SCALE: d => store.setView({ ...store.view, scale: d.scale }),
      OBR_VIEWPORT_ANIMATE_TO: d => this.animate(d.transform), OBR_VIEWPORT_ANIMATE_TO_BOUNDS: d => { const b = d.bounds as Box, scale = Math.min(innerWidth / b.width, innerHeight / b.height); this.animate({ scale, position: { x: innerWidth / 2 - (b.min.x + b.width / 2) * scale, y: innerHeight / 2 - (b.min.y + b.height / 2) * scale } }); },
      OBR_VIEWPORT_RESET: () => { store.home(); return { transform: store.view }; },
      OBR_VIEWPORT_TRANSFORM_POINT: d => ({ point: store.toScreen(d.point) }), OBR_VIEWPORT_INVERSE_TRANSFORM_POINT: d => ({ point: store.toWorld(d.point) }),

      OBR_POPOVER_OPEN: d => this.open("popover", d), OBR_POPOVER_CLOSE: d => this.close("popover", d.id), OBR_POPOVER_GET_WIDTH: width.get, OBR_POPOVER_SET_WIDTH: width.set, OBR_POPOVER_GET_HEIGHT: height.get, OBR_POPOVER_SET_HEIGHT: height.set,
      OBR_MODAL_OPEN: d => this.open("modal", d), OBR_MODAL_CLOSE: d => this.close("modal", d.id),
      OBR_ACTION_OPEN: () => { if (!this.actionOpen) this.toggleAction(); }, OBR_ACTION_CLOSE: () => this.close("action", "action"), OBR_ACTION_GET_IS_OPEN: () => ({ isOpen: this.actionOpen }),
      ...actionField("WIDTH", "width"), ...actionField("HEIGHT", "height"), ...actionField("BADGE_TEXT", "badgeText"), ...actionField("BADGE_BACKGROUND_COLOR", "badgeBackgroundColor"), ...actionField("ICON", "icon"), ...actionField("TITLE", "title"),
      OBR_NOTIFICATION_SHOW: d => { store.toast(d.message, d.variant); return { id: uid() }; }, OBR_NOTIFICATION_CLOSE: () => {},

      OBR_CONTEXT_MENU_CREATE: (d, f) => { this.menus.set(d.id, { data: d, frame: f }); }, OBR_CONTEXT_MENU_REMOVE: d => { this.menus.delete(d.id); },
      OBR_TOOL_CREATE: register(this.tools), OBR_TOOL_REMOVE: d => { this.tools.delete(d.id); if (this.activeTool === d.id) this.setTool(MOVE); else this.ui.toolsChanged(); },
      OBR_TOOL_ACTIVATE: d => this.setTool(d.id), OBR_TOOL_GET_ACTIVE: () => ({ id: this.activeTool }), OBR_TOOL_GET_METADATA: d => ({ metadata: this.toolMeta[d.id] ?? {} }),
      OBR_TOOL_SET_METADATA: d => { this.toolMeta[d.toolId] = { ...this.toolMeta[d.toolId], ...d.update }; this.ui.toolsChanged(); },
      OBR_TOOL_ACTION_CREATE: register(this.actions), OBR_TOOL_ACTION_REMOVE: unregister(this.actions),
      OBR_TOOL_MODE_CREATE: register(this.modes), OBR_TOOL_MODE_REMOVE: d => { if (this.activeMode === d.id) this.setMode(null); unregister(this.modes)(d); },
      OBR_TOOL_MODE_ACTIVATE: d => { this.setTool(d.toolId); this.setMode(d.modeId); }, OBR_TOOL_MODE_GET_ACTIVE: () => ({ id: this.activeMode ?? undefined }),

      OBR_INTERACTION_START_ITEM_INTERACTION: d => { const id = uid(), many = Array.isArray(d.baseState); this.interactions.set(id, { state: structuredClone(many ? d.baseState : [d.baseState]), many }); return { id }; },
      OBR_INTERACTION_UPDATE_ITEM_INTERACTION: d => {
        const run = this.interactions.get(d.id);
        if (!run) return;
        for (const p of d.patches) {
          const path = run.many ? [...p.path] : [0, ...p.path], last = path.pop(), target = path.reduce((o: any, k: any) => o[k], run.state);
          if (p.op !== "remove") target[last] = p.value; else if (Array.isArray(target)) target.splice(last, 1); else delete target[last];
        }
        store.preview(d.id, run.state.map(i => ({ ...i })));
      },
      OBR_INTERACTION_STOP_ITEM_INTERACTION: d => { this.interactions.delete(d.id); store.preview(d.id, null); },

      OBR_THEME_GET_THEME: () => ({ theme }),
      OBR_ASSETS_UPLOAD_IMAGES: async d => { await this.ui.upload(d.images.map((i: any) => ({ blob: i.file, name: i.name, type: d.typeHint ?? "PROP" }))); },
      OBR_ASSETS_DOWNLOAD_IMAGES: async d => ({ images: (await this.ui.pickImages(!!d.multiple, d.typeHint)).map(f => this.image(f)) }),
      OBR_ASSETS_UPLOAD_SCENES: () => { throw new Error("不支持"); }, OBR_ASSETS_DOWNLOAD_SCENES: () => ({ scenes: [] }),
    };
  }
  private needScene(): void { if (!this.store.ready) throw new Error("No scene found"); }
  /** Moves embedded images into room storage, so items stay small. */
  private async hostImages(items: TableItem[]): Promise<void> {
    const done = new Map<string, string>();
    for (const item of items) {
      const url = item.image?.url;
      if (typeof url !== "string" || !url.startsWith("data:")) continue;
      if (!done.has(url)) done.set(url, (await this.ui.upload([{ blob: await (await fetch(url)).blob(), name: item.name, type: item.layer }]))[0].url);
      item.image = { ...item.image, url: done.get(url)! };
    }
  }
  private animation = 0;
  private animate(to: { position: { x: number; y: number }; scale: number }): void {
    const from = this.store.view, start = performance.now(), run = ++this.animation;
    const step = () => {
      if (run !== this.animation) return;
      const t = Math.min(1, (performance.now() - start) / 300), k = 1 - (1 - t) ** 3;
      this.store.setView({ scale: from.scale + (to.scale - from.scale) * k, position: { x: from.position.x + (to.position.x - from.position.x) * k, y: from.position.y + (to.position.y - from.position.y) * k } });
      if (t < 1) requestAnimationFrame(step);
    };
    step();
  }
  stopAnimation(): void { this.animation++; }
}
