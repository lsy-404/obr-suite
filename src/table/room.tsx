import { useEffect, useMemo, useReducer, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { base, imageItem, textContent, withText } from "./build";
import { Files, type FileRow } from "./files";
import { boundsOf, LAYERS, plainText } from "./geometry";
import { Host } from "./host";
import { Icon } from "./icons";
import { Input } from "./input";
import type { TableItem, Vec } from "./items";
import { draw, whenImageLoads } from "./render";
import { Store, type Topic } from "./store";
import { NATIVE_MODES, NATIVE_TOOLS } from "./tools";

const KINDS = [["MAP", "地图"], ["CHARACTER", "角色"], ["MOUNT", "坐骑"], ["PROP", "道具"], ["ATTACHMENT", "附件"]] as const;
const LAYER_NAMES: Record<string, string> = { MAP: "地图", DRAWING: "绘制", PROP: "道具", MOUNT: "坐骑", CHARACTER: "角色", ATTACHMENT: "附件", NOTE: "便签", TEXT: "文字", FOG: "迷雾" };
type Popup = "room" | "scene" | "grid" | "files" | null;

function toast(text: string, variant = "DEFAULT"): void {
  const el = document.createElement("div");
  el.textContent = text; el.className = variant.toLowerCase();
  document.getElementById("toasts")!.append(el);
  setTimeout(() => el.remove(), 5000);
}

class Session {
  readonly store: Store; readonly host: Host; readonly files: Files; readonly input: Input;
  private stop = new AbortController();
  private dirty = true;
  private raf = 0;
  menu: { x: number; y: number } | null = null;
  text: { at: Vec } | null = null;
  picking: { type?: string; multiple: boolean; done: (files: FileRow[]) => void } | null = null;
  popup: Popup = null;
  constructor(id: string, guest: { id: string; name: string } | null, readonly refresh: () => void, onEnd: (reason: "gone" | "kicked" | "denied") => void) {
    const canvas = document.getElementById("map") as HTMLCanvasElement;
    canvas.hidden = false;
    this.store = new Store(id, guest, onEnd, toast);
    this.files = new Files(this.store);
    this.host = new Host(this.store, {
      toolsChanged: () => { this.input?.dropPolygon(); refresh(); },
      upload: files => Promise.all(files.map(f => this.files.upload(f.blob, f.name, f.type))),
      pickImages: (multiple, type) => new Promise(done => { this.picking?.done([]); this.picking = { type, multiple, done }; this.popup = "files"; refresh(); }),
    });
    this.input = new Input(canvas, this.store, this.host, {
      openMenu: (x, y) => { this.menu = { x, y }; refresh(); },
      closeMenu: () => { if (this.menu || this.popup && this.popup !== "files") { this.menu = null; this.popup = null; refresh(); } },
      editText: at => { this.text = { at }; refresh(); },
      dropFiles: (files, at) => void this.guard(async () => this.place(await Promise.all(files.map(f => this.files.upload(f, f.name))), at)),
      dropAsset: (file, at) => void this.guard(async () => this.place((await this.files.list()).filter(f => f.id === file), at)),
    }, this.stop.signal);
    whenImageLoads(() => { this.dirty = true; });
    for (const topic of ["items", "local", "live", "grid", "fog", "view", "player", "ready"] as Topic[]) this.store.on(topic, () => { this.dirty = true; });
    for (const topic of ["player", "party", "scenes", "grid", "fog", "status", "ready"] as Topic[]) this.store.on(topic, refresh);
    addEventListener("resize", () => { this.dirty = true; }, { signal: this.stop.signal });
    const first = this.store.on("ready", () => { if (this.store.ready) { first(); void this.host.start(); } });
    const frame = () => {
      this.raf = requestAnimationFrame(frame);
      if (!this.store.me) return;
      const items = this.dirty || this.moving ? this.store.shown() : null;
      if (!items) return;
      this.dirty = false;
      this.moving = [...items.values()].some(i => i.type === "EFFECT" && i.visible);
      draw(canvas, { items, grid: this.store.grid, fog: this.store.fog, view: this.store.view, selection: this.store.me.selection ?? [], gm: this.store.gm, handles: this.input.handles, marquee: this.input.marquee });
    };
    frame();
    this.store.connect();
  }
  private moving = false;
  close(): void { cancelAnimationFrame(this.raf); this.stop.abort(); this.store.close(); }
  async guard(job: () => Promise<void>): Promise<void> { try { await job(); } catch (error) { toast((error as Error).message, "ERROR"); } }
  place(files: FileRow[], at?: Vec): void {
    const { store, input } = this, where = at ?? store.toWorld({ x: innerWidth / 2, y: innerHeight / 2 });
    const usable = files.filter(f => store.gm || f.type !== "MAP"), blank = ![...store.items.values()].some(i => i.layer === "MAP");
    const placed: TableItem[] = [], items = usable.map((file, n) => {
      const map = file.type === "MAP", item = imageItem(store, file, map && blank ? { x: 0, y: 0 } : where);
      if (map && !blank) { const k = store.grid.dpi / item.grid.dpi; item.position = { x: where.x - file.width * k / 2, y: where.y - file.height * k / 2 }; }
      item.position = input.settle(item, item.position); item.zIndex += n;
      const near = (i: TableItem) => i.layer === item.layer && Math.hypot(i.position.x - item.position.x, i.position.y - item.position.y) < store.grid.dpi / 2;
      while (!map && [...store.items.values(), ...placed].some(near)) item.position = { x: item.position.x + store.grid.dpi, y: item.position.y };
      placed.push(item);
      return item;
    });
    if (!items.length) return;
    store.add(items);
    if (blank && items.some(i => i.layer === "MAP")) store.home(); else store.select(items.filter(i => !i.locked).map(i => i.id));
  }
}

export function Room({ id, guest, onDenied }: { id: string; guest: { id: string; name: string } | null; onDenied: () => void }) {
  const [, refresh] = useReducer((n: number, _: void) => n + 1, 0), [ended, setEnded] = useState(""), [s, setSession] = useState<Session | null>(null);
  useEffect(() => {
    const session = new Session(id, guest, () => refresh(), reason => reason === "denied" ? onDenied() : setEnded(reason === "kicked" ? "你已被移出房间" : "房间不存在或已删除"));
    setSession(session);
    return () => session.close();
  }, []);
  if (ended) return <div class="sheet"><p>{ended}</p><a class="button primary" href="/">返回</a></div>;
  if (!s?.store.me) return <div class="sheet"><p>正在进入房间</p></div>;
  const { store } = s, show = (popup: Popup) => { s.menu = null; s.popup = s.popup === popup ? null : popup; refresh(); };
  document.title = store.name;
  return <>
    <TopBar s={s} show={show} />
    <Toolbar s={s} show={show} />
    <Players s={s} />
    {!store.online && <div class="offline">正在重新连接</div>}
    {s.popup === "files" && <FilesPanel s={s} close={() => { s.picking?.done([]); s.picking = null; s.popup = null; refresh(); }} />}
    {s.popup === "grid" && <GridPanel s={s} />}
    {s.menu && <Menu s={s} close={() => { s.menu = null; refresh(); }} />}
    {s.text && <TextInput s={s} close={() => { s.text = null; refresh(); }} />}
  </>;
}

const Button = ({ icon, label, on, onClick, id, children }: { icon?: string; label: string; on?: boolean; onClick: () => void; id?: string; children?: ComponentChildren }) =>
  <button id={id} class={`icon${on ? " on" : ""}`} title={label} aria-label={label} aria-pressed={on} onClick={onClick}>{icon ? <Icon name={icon} /> : children}</button>;

function TopBar({ s, show }: { s: Session; show: (p: Popup) => void }) {
  const { store } = s, scene = store.scenes.find(x => x.id === store.scene);
  const invite = async () => { try { await navigator.clipboard.writeText(location.href); toast("已复制邀请链接", "SUCCESS"); } catch { prompt("邀请链接", location.href); } };
  const rename = (id: string, name: string) => { const next = prompt("场景名", name)?.trim(); if (next) store.send({ t: "scene.rename", id, name: next }); };
  return <header class="top bar">
    <a class="icon" href="/" title="房间列表" aria-label="房间列表"><Icon name="home" /></a>
    <b class="room">{store.name}</b>
    <button class="icon" title="复制邀请链接" aria-label="复制邀请链接" onClick={() => void invite()}><Icon name="link" /></button>
    {store.gm ? <button class="scene" aria-expanded={s.popup === "scene"} onClick={() => show("scene")}>{scene?.name}<Icon name="down" /></button> : <span class="scene">{scene?.name}</span>}
    {s.popup === "scene" && <div class="popup scenes">{store.scenes.map(x => <div class={`line${x.id === store.scene ? " on" : ""}`} key={x.id}>
      <button onClick={() => { store.send({ t: "scene.open", id: x.id }); show(null); }}>{x.name}</button>
      <Button icon="edit" label={`给${x.name}改名`} onClick={() => rename(x.id, x.name)} />
      <Button icon="trash" label={`删除${x.name}`} onClick={() => { if (confirm(`删除场景“${x.name}”？`)) store.send({ t: "scene.delete", id: x.id }); }} />
    </div>)}<button class="line" onClick={() => { const name = prompt("场景名", `场景 ${store.scenes.length + 1}`)?.trim(); if (name) { store.send({ t: "scene.add", name }); show(null); } }}><Icon name="plus" />新建场景</button></div>}
  </header>;
}

function Toolbar({ s, show }: { s: Session; show: (p: Popup) => void }) {
  const { host, store } = s, native = NATIVE_TOOLS.filter(t => !t.gm || store.gm), modes = NATIVE_MODES[host.activeTool] ?? [], registered = host.modesOf(), actions = [...host.actions].filter(([, r]) => host.icon(r));
  const face = (i?: { icon: string; label: string }) => i && <img src={i.icon} alt="" />;
  const count = modes.length + registered.length;
  return <>
    <nav class="tools bar" aria-label="工具">
      {host.action.icon && <Button id="action-button" label={host.action.title} on={host.actionOpen} onClick={() => host.toggleAction()}><img class="color" src={host.action.icon} alt="" />{host.action.badgeText && <i class="badge" style={{ background: host.action.badgeBackgroundColor }}>{host.action.badgeText}</i>}</Button>}
      <Button icon="image" label="图片" on={s.popup === "files"} onClick={() => show("files")} />
      <hr />
      {native.map(t => <Button key={t.id} icon={t.icon} label={`${t.label}（${t.key.toUpperCase()}）`} on={host.activeTool === t.id} onClick={() => host.setTool(t.id)} />)}
      {[...host.tools].map(([id, r]) => { const i = host.icon(r); return i && <Button key={id} id={`tool-${id}`} label={r.data.shortcut ? `${i.label}（${r.data.shortcut}）` : i.label} on={host.activeTool === id} onClick={() => r.data.onClick || !host.modesOf().length && !r.data.defaultMode ? host.clickTool(id, `tool-${id}`) : host.setTool(id)}>{face(i)}</Button>; })}
      <hr />
      {store.gm && <Button icon="grid" label="网格与迷雾" on={s.popup === "grid"} onClick={() => show("grid")} />}
      {store.gm && <Button icon="pack" label="导入与导出" onClick={() => host.openPage("com.obr-suite/world-pack", "/suite/settings.html?tab=worldPack", 860, 720)} />}
      <Button icon="view" label="回到地图" onClick={() => store.home()} />
    </nav>
    {count + actions.length > 1 && <nav class="modes bar" aria-label="工具选项">
      {modes.map(m => <Button key={m.id} icon={m.icon} label={m.label} on={host.activeMode === m.id} onClick={() => host.setMode(m.id)} />)}
      {registered.map(([id, r]) => { const i = host.icon(r, [], true)!; return <Button key={id} id={`mode-${id}`} label={i.label} on={host.activeMode === id} onClick={() => r.data.onClick ? host.clickMode(id, `mode-${id}`) : host.setMode(id)}>{face(i)}</Button>; })}
      {actions.map(([id, r]) => { const i = host.icon(r)!; return <Button key={id} id={`action-${id}`} label={i.label} onClick={() => host.clickAction(id, `action-${id}`)}>{face(i)}</Button>; })}
    </nav>}
  </>;
}

function Players({ s }: { s: Session }) {
  const { store } = s, [open, setOpen] = useState("");
  const all = [store.me, ...store.peers.values()];
  return <aside class="players">{all.map(p => { const own = p === store.me; return <div key={p.connectionId} class="player bar">
    <button class="who" aria-expanded={open === p.connectionId} onClick={() => setOpen(open === p.connectionId ? "" : p.connectionId)}><i style={{ background: p.color }} /><span>{p.name}</span>{p.role === "GM" && <Icon name="crown" />}</button>
    {open === p.connectionId && <div class="line">
      {own && <><input aria-label="名字" value={p.name} maxLength={24} onChange={e => { const name = e.currentTarget.value.trim(); if (name) store.setMe({ name }); }} /><input type="color" aria-label="颜色" value={p.color} onChange={e => store.setMe({ color: e.currentTarget.value })} /></>}
      {own && store.gm && <Button icon="eye" label="让玩家跟随我的视野" on={store.me.syncView} onClick={() => { store.setMe({ syncView: !store.me.syncView }); store.setView(store.view); }} />}
      {!own && store.gm && <><Button icon="crown" label={p.role === "GM" ? "取消主持人" : "设为主持人"} on={p.role === "GM"} onClick={() => store.send({ t: "role", id: p.id, role: p.role === "GM" ? "PLAYER" : "GM" })} /><Button icon="close" label="移出房间" onClick={() => { if (confirm(`移出 ${p.name}？`)) store.send({ t: "kick", id: p.id }); }} /></>}
    </div>}
  </div>; })}</aside>;
}

function FilesPanel({ s, close }: { s: Session; close: () => void }) {
  const { files, store } = s, picking = s.picking, [kind, setKind] = useState<string>(picking?.type ?? (store.gm && ![...store.items.values()].some(i => i.layer === "MAP") ? "MAP" : "CHARACTER"));
  const [rows, setRows] = useState<FileRow[] | null>(null), [busy, setBusy] = useState(0), [chosen, setChosen] = useState<string[]>([]), picker = useRef<HTMLInputElement>(null);
  useEffect(() => void s.guard(async () => setRows(await files.list())), []);
  const upload = async (list: File[]) => {
    setBusy(list.length);
    for (const file of list) { await s.guard(async () => { const row = await files.upload(file, file.name, kind); setRows(old => [row, ...old ?? []]); }); setBusy(n => n - 1); }
  };
  const finish = (list: FileRow[]) => { picking!.done(list); s.picking = null; s.popup = null; s.refresh(); };
  const click = (row: FileRow) => !picking ? s.place([row]) : !picking.multiple ? finish([row]) : setChosen(c => c.includes(row.id) ? c.filter(x => x !== row.id) : [...c, row.id]);
  const remove = (row: FileRow) => { if (confirm(`删除“${row.name}”？使用它的物件会失去图片。`)) void s.guard(async () => { await files.remove(row.id); setRows(old => old!.filter(x => x.id !== row.id)); }); };
  return <section class="files" aria-label="图片" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); const list = [...e.dataTransfer?.files ?? []]; if (list.length) void upload(list); }}>
    <div class="line tabs">{KINDS.map(([id, name]) => <button key={id} class={kind === id ? "on" : ""} onClick={() => setKind(id)}>{name}</button>)}<Button icon="close" label="关闭" onClick={close} /></div>
    <div class="cells">
      <button class="add" onClick={() => picker.current!.click()} disabled={busy > 0}><Icon name="plus" />{busy > 0 ? `上传中 ${busy}` : "上传"}</button>
      {rows?.filter(r => r.type === kind).map(row => <div class={`cell${chosen.includes(row.id) ? " on" : ""}`} key={row.id}>
        <button title={row.name} draggable onDragStart={e => e.dataTransfer!.setData("table/asset", row.id)} onClick={() => click(row)}><img src={row.url} alt="" loading="lazy" draggable={false} /><span>{row.name}</span></button>
        {!picking && <Button icon="trash" label={`删除${row.name}`} onClick={() => remove(row)} />}
      </div>)}
    </div>
    {picking?.multiple && <button class="primary" disabled={!chosen.length} onClick={() => finish(rows!.filter(r => chosen.includes(r.id)))}>选用 {chosen.length} 张</button>}
    <input ref={picker} type="file" accept="image/*" multiple hidden onChange={e => { const list = [...e.currentTarget.files ?? []]; e.currentTarget.value = ""; void upload(list); }} />
  </section>;
}

function GridPanel({ s }: { s: Session }) {
  const { store } = s, { grid, fog } = store, set = (t: "grid" | "fog", value: object) => store.send({ t, scene: store.scene, value });
  const hex = ({ DARK: "#000000", LIGHT: "#ffffff", HIGHLIGHT: "#bb99ff" } as Record<string, string>)[grid.color] ?? grid.color;
  return <section class="popup grid bar">
    <label>每格<input value={grid.scale} onChange={e => { const v = e.currentTarget.value.trim(); if (/^\d+(\.\d+)?\s*\S*$/.test(v)) set("grid", { scale: v }); else e.currentTarget.value = grid.scale; }} /></label>
    <label>距离<select value={grid.measurement} onChange={e => set("grid", { measurement: e.currentTarget.value })}><option value="CHEBYSHEV">斜向算一格</option><option value="ALTERNATING">斜向一二交替</option><option value="EUCLIDEAN">直线</option><option value="MANHATTAN">横竖相加</option></select></label>
    <label>网格线<input type="color" value={hex} onChange={e => set("grid", { color: e.currentTarget.value })} /><input type="range" min="0" max="1" step="0.05" aria-label="网格线浓度" value={grid.opacity} onChange={e => set("grid", { opacity: Number(e.currentTarget.value) })} /></label>
    <label>虚线<input type="checkbox" checked={grid.lineType === "DASHED"} onChange={e => set("grid", { lineType: e.currentTarget.checked ? "DASHED" : "SOLID" })} /></label>
    <label>迷雾盖满全图<input type="checkbox" checked={fog.filled} onChange={e => set("fog", { filled: e.currentTarget.checked })} /></label>
    <label>迷雾颜色<input type="color" value={fog.color} onChange={e => set("fog", { color: e.currentTarget.value })} /></label>
  </section>;
}

function Menu({ s, close }: { s: Session; close: () => void }) {
  const { store, host, input } = s, box = useRef<HTMLDivElement>(null), embeds = useRef<HTMLDivElement>(null), at = s.menu!;
  const items = (store.me.selection ?? []).map(id => store.items.get(id)).filter((i): i is TableItem => !!i), one = items.length === 1 ? items[0] : null;
  const rows = useMemo(() => [...host.menus].map(([id, r]) => ({ id, r, icon: host.icon(r, items) })).filter(x => x.icon), [at]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.left = `${Math.max(8, Math.min(at.x, innerWidth - el.offsetWidth - 8))}px`;
    el.style.top = `${Math.max(8, Math.min(at.y, innerHeight - el.offsetHeight - 8))}px`;
  }, [at, items.length]);
  useEffect(() => {
    const open = rows.filter(x => x.r.data.embed).map(x => { const e = host.embed(x.r, x.id); e.el.title = x.icon!.label; embeds.current?.append(e.el); return e; });
    return () => open.forEach(e => e.close());
  }, [at]);
  if (!items.length) return null;
  const set = (patch: (i: TableItem) => Partial<TableItem>) => store.update(items.map(i => ({ id: i.id, ...patch(i) })));
  const act = (run: () => void) => () => { close(); run(); };
  const hidden = items.every(i => !i.visible), locked = items.every(i => i.locked), orders = [...store.items.values()].map(i => i.zIndex), owner = new Set(items.map(i => i.createdUserId)).size === 1 ? items[0].createdUserId : "", people = [...new Map([store.me, ...store.peers.values()].map(p => [p.id, p])).values()];
  return <div class="menu" ref={box} role="menu">
    <div class="line">
      {store.gm && <Button icon={hidden ? "hide" : "eye"} label={hidden ? "显示" : "隐藏"} on={hidden} onClick={() => set(() => ({ visible: hidden }))} />}
      {store.gm && <Button icon={locked ? "lock" : "unlock"} label={locked ? "解锁" : "锁定"} on={locked} onClick={() => set(() => ({ locked: !locked }))} />}
      <Button icon="up" label="移到最前" onClick={() => set(() => ({ zIndex: Math.max(...orders) + 1 }))} />
      <Button icon="bottom" label="移到最后" onClick={() => set(() => ({ zIndex: Math.min(...orders) - 1 }))} />
      <Button icon="copy" label="复制" onClick={act(() => input.duplicate(items, store.grid.dpi))} />
      <Button icon="trash" label="删除" onClick={act(() => store.remove(items.map(i => i.id)))} />
    </div>
    {one?.text && <label>文字<input value={plainText(one.text)} onChange={e => set(i => ({ text: withText(i.text, e.currentTarget.value), ...(i.type === "IMAGE" && e.currentTarget.value.trim() && { name: e.currentTarget.value.trim() }) }))} /></label>}
    {one?.layer === "MAP" && one.type === "IMAGE" && store.gm && <label>横向格数<input type="number" min="1" max="500" step="any" value={+(one.image.width / one.grid.dpi).toFixed(2)} onChange={e => { const n = Number(e.currentTarget.value); if (n >= 1) set(i => ({ grid: { ...i.grid, dpi: i.image.width / n } })); }} /></label>}
    {store.gm && <label>图层<select value={one?.layer ?? ""} onChange={e => { const layer = e.currentTarget.value; set(() => ({ layer })); }}>{!one && <option value="" />}{LAYERS.filter(l => LAYER_NAMES[l] || l === one?.layer).map(l => <option key={l} value={l}>{LAYER_NAMES[l] ?? l}</option>)}</select></label>}
    {store.gm && items.some(i => i.layer === "CHARACTER" || i.layer === "MOUNT") && <label>归属<select value={owner} onChange={e => { const createdUserId = e.currentTarget.value; set(() => ({ createdUserId })); }}>{!people.some(p => p.id === owner) && <option value={owner} />}{people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
    {rows.filter(x => !x.r.data.embed).map(({ id, icon }) => <button key={id} id={`menu-${id}`} role="menuitem" class="line" onClick={act(() => host.clickMenu(id, items, `menu-${id}`))}><img src={icon!.icon} alt="" />{icon!.label}</button>)}
    <div ref={embeds} />
  </div>;
}

function TextInput({ s, close }: { s: Session; close: () => void }) {
  const { store } = s, { at } = s.text!, p = store.toScreen(at), input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => input.current!.focus(), []);
  const done = () => {
    const text = input.current!.value.trim();
    if (text) store.add([{ ...base(store, "TEXT", "TEXT", text.slice(0, 40), at), text: textContent(text, { fontSize: store.grid.dpi / 3, fillColor: store.me.color, strokeWidth: 2, textAlign: "LEFT", textAlignVertical: "TOP" }) }]);
    close();
  };
  return <textarea ref={input} class="write" aria-label="文字" style={{ left: p.x, top: p.y }} rows={2} onBlur={done} onKeyDown={e => { if (e.key === "Escape") { input.current!.value = ""; input.current!.blur(); } if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); input.current!.blur(); } }} />;
}
