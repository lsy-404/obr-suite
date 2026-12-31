import type { TableItem, Update, Vec } from "./items";
import { bounds, boundsOf, lockedBy, type Box } from "./geometry";
import { HANDLE, handles } from "./render";
import { base } from "./build";
import type { Host } from "./host";
import type { Store } from "./store";
import { DRAW, FOG, MEASURE, MOVE, NATIVE_TOOLS, POINT, SELECT, TEXT } from "./tools";

interface Run { move(world: Vec, e: PointerEvent, screen: Vec): void; end?(world: Vec, e: PointerEvent): void; cancel?(): void }
interface Gesture { button: number; screen: Vec; world: Vec; event: ReturnType<Host["pointer"]>; dragging: boolean; run?: Run; sdk: boolean; hold: number }
export interface InputUi { openMenu(x: number, y: number): void; closeMenu(): void; editText(at: Vec): void; dropFiles(files: File[], at: Vec): void; dropAsset(id: string, at: Vec): void }
const CSS_CURSOR: Record<string, string> = { DEFAULT: "default", GRAB: "grab", GRABBING: "grabbing", POINTER: "pointer", CROSSHAIR: "crosshair", MOVE: "move" };
const COMMON = { strokeDash: [], strokeOpacity: 1 };

export class Input {
  marquee?: { from: Vec; to: Vec };
  polygon: Vec[] = [];
  private gesture: Gesture | null = null;
  private touches = new Map<number, Vec>();
  private pinch: { distance: number; center: Vec } | null = null;
  private space = false;
  private clipboard: TableItem[] = [];

  constructor(private canvas: HTMLCanvasElement, private store: Store, private host: Host, private ui: InputUi, signal: AbortSignal) {
    const on = <K extends keyof HTMLElementEventMap>(type: K, run: (e: HTMLElementEventMap[K]) => void, options = {}) => canvas.addEventListener(type, run as EventListener, { signal, ...options });
    on("pointerdown", e => this.down(e)); on("pointermove", e => this.move(e)); on("pointerup", e => this.up(e)); on("pointercancel", e => this.cancel(e));
    on("dblclick", e => { if (this.polygon.length) this.finishPolygon(); else host.modeEvent("TOOL_DOUBLE_CLICK", host.pointer(this.world(e), e)); });
    on("contextmenu", e => e.preventDefault());
    on("wheel", e => { e.preventDefault(); host.stopAnimation(); if (e.ctrlKey || Math.abs(e.deltaY) >= 40 && !e.deltaX) this.zoom({ x: e.clientX, y: e.clientY }, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015))); else this.pan(-e.deltaX, -e.deltaY); }, { passive: false });
    on("dragover", e => e.preventDefault());
    on("drop", e => {
      e.preventDefault();
      const at = this.world(e), id = e.dataTransfer?.getData("table/asset"), files = [...e.dataTransfer?.files ?? []];
      if (id) ui.dropAsset(id, at); else if (files.length) ui.dropFiles(files, at);
    });
    addEventListener("keydown", e => this.key(e, true), { signal }); addEventListener("keyup", e => this.key(e, false), { signal });
  }
  private world(e: MouseEvent): Vec { return this.store.toWorld({ x: e.clientX, y: e.clientY }); }
  private get native(): boolean { return !this.host.activeMode || !this.host.modes.has(this.host.activeMode); }
  get handles(): boolean { return this.native && !this.gesture?.dragging && (this.host.activeTool === MOVE || this.host.activeTool === SELECT) && !!this.selected().length; }
  /** Players handle what they made or were given; everything else belongs to the GM. */
  private owns(item: TableItem): boolean { return item.createdUserId === this.store.me.id && item.layer !== "MAP" && item.layer !== "FOG"; }
  editable(item?: TableItem): item is TableItem {
    if (!item || !this.store.items.has(item.id) || lockedBy(item, this.store.items)) return false;
    return this.store.gm || this.owns(item);
  }
  private selected(): TableItem[] { return (this.store.me.selection ?? []).map(id => this.store.items.get(id)).filter((i): i is TableItem => this.editable(i)); }

  // ---------- view ----------
  private pan(dx: number, dy: number): void { const { position: p, scale } = this.store.view; this.host.stopAnimation(); this.store.setView({ scale, position: { x: p.x + dx, y: p.y + dy } }); }
  zoom(at: Vec, factor: number): void {
    const w = this.store.toWorld(at), scale = Math.max(0.03, Math.min(6, this.store.view.scale * factor));
    this.store.setView({ scale, position: { x: at.x - w.x * scale, y: at.y - w.y * scale } });
  }

  // ---------- pointer ----------
  private down(e: PointerEvent): void {
    const screen = { x: e.clientX, y: e.clientY }, { host, canvas } = this;
    focus();
    (document.activeElement as HTMLElement | null)?.blur();
    this.ui.closeMenu(); host.clickAway(); host.stopAnimation();
    canvas.setPointerCapture(e.pointerId);
    if (e.pointerType === "touch") {
      this.touches.set(e.pointerId, screen);
      if (this.touches.size === 2) { this.abort(); this.pinch = this.span(); return; }
      if (this.touches.size > 2) return;
    }
    const world = this.world(e), event = host.pointer(world, e), g: Gesture = this.gesture = { button: e.button, screen, world, event, dragging: false, sdk: !this.native, hold: 0 };
    if (e.button === 1 || this.space) { g.run = this.panning(); g.sdk = false; return; }
    if (e.button === 2) { g.sdk = false; return; }
    if (e.pointerType === "touch") g.hold = window.setTimeout(() => { if (this.gesture === g && !g.dragging) { this.abort(); this.menu(screen, world); } }, 500);
    if (g.sdk) return void host.modeEvent("TOOL_DOWN", event);
    g.run = this.grip(screen);
    if (g.run) g.dragging = true;
    else if (host.activeTool === POINT) { g.run = this.point(world); g.dragging = true; }
  }
  private move(e: PointerEvent): void {
    const screen = { x: e.clientX, y: e.clientY }, world = this.world(e), { host } = this, g = this.gesture;
    if (this.touches.has(e.pointerId)) this.touches.set(e.pointerId, screen);
    if (this.pinch) {
      const next = this.span(), last = this.pinch;
      this.pinch = next;
      this.pan(next.center.x - last.center.x, next.center.y - last.center.y);
      return this.zoom(next.center, next.distance / (last.distance || 1));
    }
    if (!g) {
      if (!this.native) host.modeEvent("TOOL_MOVE", host.pointer(world, e));
      if (this.polygon.length) this.previewPolygon(world);
      return this.setCursor(world);
    }
    if (!g.dragging) {
      if (Math.hypot(screen.x - g.screen.x, screen.y - g.screen.y) < (e.pointerType === "touch" ? 8 : 4)) return;
      g.dragging = true;
      clearTimeout(g.hold);
      if (g.button === 2) g.run = this.panning();
      else if (g.sdk) {
        host.modeEvent("TOOL_DRAG_START", g.event);
        if (!host.preventsDrag(g.event.target)) g.run = this.dragOrPan(g.event.target);
      } else g.run ??= this.begin(g);
      this.setCursor(world);
    }
    g.run?.move(world, e, screen);
    if (g.sdk) host.modeEvent("TOOL_DRAG_MOVE", host.pointer(world, e));
  }
  private up(e: PointerEvent): void {
    this.touches.delete(e.pointerId);
    if (this.pinch) { if (this.touches.size < 2) this.pinch = null; return; }
    const g = this.gesture, world = this.world(e), { host } = this;
    this.gesture = null;
    if (!g) return;
    clearTimeout(g.hold);
    if (g.sdk) host.modeEvent("TOOL_UP", host.pointer(world, e));
    if (g.dragging) {
      g.run?.end?.(world, e);
      if (g.sdk) host.modeEvent("TOOL_DRAG_END", host.pointer(world, e));
    } else if (g.button === 2) this.menu(g.screen, world);
    else if (g.sdk) host.modeEvent("TOOL_CLICK", host.pointer(world, e));
    else if (g.button === 0) this.click(world, e, g.event.target);
    this.setCursor(world);
    this.store.emit("view");
  }
  private cancel(e: PointerEvent): void { this.touches.delete(e.pointerId); if (this.touches.size < 2) this.pinch = null; this.abort(); }
  abort(): void {
    const g = this.gesture;
    this.gesture = null;
    if (!g) return;
    clearTimeout(g.hold);
    g.run?.cancel?.();
    if (g.sdk && g.dragging) this.host.modeEvent("TOOL_DRAG_CANCEL", g.event);
  }
  private span() { const [a, b] = [...this.touches.values()]; return { distance: Math.hypot(a.x - b.x, a.y - b.y), center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }; }
  private setCursor(world: Vec): void {
    const { host } = this, g = this.gesture, target = host.target(world), wanted = this.native ? undefined : host.cursor(target, !!g?.dragging);
    const tool = host.activeTool, plain = tool === MOVE || tool === SELECT || host.activeMode === "table/fog/select";
    this.canvas.style.cursor = wanted ? CSS_CURSOR[wanted] ?? wanted : !this.native || !plain ? "crosshair" : g?.dragging ? "grabbing" : this.editable(target) ? "pointer" : "default";
  }

  // ---------- actions ----------
  private menu(screen: Vec, world: Vec): void {
    const target = this.host.target(world);
    if (!target || !this.store.items.has(target.id) || !this.store.gm && !this.owns(target)) return;
    if (!this.store.me.selection?.includes(target.id)) this.store.select([target.id]);
    this.ui.openMenu(screen.x, screen.y);
  }
  private click(world: Vec, e: PointerEvent, target?: TableItem): void {
    const { store, host } = this, tool = host.activeTool;
    if (tool === TEXT) return this.ui.editText(world);
    if (host.activeMode === "table/fog/polygon") {
      const p = host.snap(world, e.altKey ? 0 : 1, true, false), first = this.polygon[0];
      if (first && this.polygon.length > 2 && Math.hypot(first.x - p.x, first.y - p.y) < 12 / store.view.scale) return this.finishPolygon();
      this.polygon.push(p);
      return this.previewPolygon(world);
    }
    if (tool !== MOVE && tool !== SELECT && tool !== FOG) return;
    if (!this.editable(target)) return e.shiftKey ? undefined : store.select([]);
    const now = store.me.selection ?? [];
    store.select(!e.shiftKey ? [target.id] : now.includes(target.id) ? now.filter(id => id !== target.id) : [...now, target.id]);
  }
  private begin(g: Gesture): Run {
    const { activeTool, activeMode } = this.host;
    if (activeTool === DRAW) return this.draw(activeMode!.split("/").pop()!, "DRAWING", g.world);
    if (activeTool === FOG && activeMode !== "table/fog/select" && activeMode !== "table/fog/polygon") return this.draw(activeMode!.split("/").pop()!, "FOG", g.world);
    if (activeTool === MEASURE) return this.measure(g.world);
    if (activeTool === SELECT && !this.editable(g.event.target)) return this.marqueeRun(g.screen, g.event.shiftKey);
    return this.dragOrPan(g.event.target);
  }
  private dragOrPan(target?: TableItem): Run {
    if (!this.editable(target)) return this.panning();
    if (!this.store.me.selection?.includes(target.id)) this.store.select([target.id]);
    return this.drag(this.selected(), this.gesture!.world);
  }
  private panning(): Run { let last = this.gesture!.screen; return { move: (_, __, s) => { this.pan(s.x - last.x, s.y - last.y); last = s; } }; }

  /** Images settle on cells by their size: odd sizes on centers, even sizes on corners. */
  settle(item: TableItem, position: Vec): Vec {
    if (item.type !== "IMAGE") return position;
    if (item.layer === "MAP") return this.host.snap(position, 1, true, false);
    const cells = Math.round(item.image.width * Math.abs(item.scale.x) / (item.grid?.dpi || 1));
    return this.host.snap(position, 1, cells > 0 && cells % 2 === 0, cells % 2 === 1 || cells === 0);
  }
  private drag(items: TableItem[], from: Vec): Run {
    const id = crypto.randomUUID(), at = (w: Vec, settle: boolean): Update[] => items.map(i => { const p = { x: i.position.x + w.x - from.x, y: i.position.y + w.y - from.y }; return { id: i.id, position: settle ? this.settle(i, p) : p }; });
    return {
      move: w => this.store.preview(id, at(w, false)),
      end: (w, e) => { this.store.update(at(w, !e.altKey)); this.store.preview(id, null); },
      cancel: () => this.store.preview(id, null),
    };
  }
  private grip(screen: Vec): Run | undefined {
    if (!this.handles) return;
    const items = this.selected(), box = boundsOf(items), at = handles(box, this.store.view), near = (p: Vec) => Math.hypot(p.x - screen.x, p.y - screen.y) <= HANDLE + 7;
    return near(at.resize) ? this.resize(items, box) : near(at.rotate) ? this.rotate(items, box) : undefined;
  }
  private transform(make: (w: Vec, e: PointerEvent) => Update[]): Run {
    const id = crypto.randomUUID();
    return {
      move: (w, e) => this.store.preview(id, make(w, e)),
      end: (w, e) => { this.store.update(make(w, e)); this.store.preview(id, null); },
      cancel: () => this.store.preview(id, null),
    };
  }
  private resize(items: TableItem[], box: Box): Run {
    const dpi = this.store.grid.dpi, size = Math.max(box.width, box.height) || 1;
    return this.transform((w, e) => {
      let k = Math.max(0.02, Math.max((w.x - box.min.x) / (box.width || 1), (w.y - box.min.y) / (box.height || 1)));
      if (!e.altKey) k = Math.max(1, Math.round(size * k / (dpi / 2))) * (dpi / 2) / size;
      return items.map(i => ({ id: i.id, scale: { x: i.scale.x * k, y: i.scale.y * k }, position: { x: box.min.x + (i.position.x - box.min.x) * k, y: box.min.y + (i.position.y - box.min.y) * k } }));
    });
  }
  private rotate(items: TableItem[], { center }: Box): Run {
    return this.transform((w, e) => {
      let turn = Math.atan2(w.x - center.x, center.y - w.y) * 180 / Math.PI;
      if (!e.altKey) turn = Math.round(turn / 15) * 15;
      const a = turn * Math.PI / 180;
      return items.map(i => { const x = i.position.x - center.x, y = i.position.y - center.y; return { id: i.id, rotation: i.rotation + turn, position: { x: center.x + x * Math.cos(a) - y * Math.sin(a), y: center.y + x * Math.sin(a) + y * Math.cos(a) } }; });
    });
  }
  private marqueeRun(from: Vec, add: boolean): Run {
    const before = add ? this.store.me.selection ?? [] : [];
    const done = () => { this.marquee = undefined; this.store.emit("view"); };
    return {
      move: (_, __, to) => { this.marquee = { from, to }; this.store.emit("view"); },
      end: (_, e) => {
        const a = this.store.toWorld(from), b = this.store.toWorld({ x: e.clientX, y: e.clientY }), x = [a.x, b.x].sort((p, q) => p - q), y = [a.y, b.y].sort((p, q) => p - q);
        const inside = [...this.store.items.values()].filter(i => i.layer !== "FOG" && this.editable(i) && (c => c.x >= x[0] && c.x <= x[1] && c.y >= y[0] && c.y <= y[1])(bounds(i).center));
        done();
        this.store.select([...new Set([...before, ...inside.map(i => i.id)])]);
      },
      cancel: done,
    };
  }
  private measure(from: Vec): Run {
    const { host, store } = this, id = crypto.randomUUID(), start = host.snap(from, 1, false), item = { ...base(store, "RULER", "RULER", "测距", { x: 0, y: 0 }), startPosition: start, endPosition: start, measurement: "", style: { variant: "DASHED" } };
    const stop = () => store.preview(id, null);
    return {
      move: (w, e) => { const end = e.altKey ? w : host.snap(w, 1, false), { parsed } = host.scale(); store.preview(id, [{ ...item, endPosition: end, measurement: `${+(host.distance(start, end) * parsed.multiplier).toFixed(1)}${parsed.unit}` }]); },
      end: stop, cancel: stop,
    };
  }
  private point(at: Vec): Run {
    const { store } = this, id = crypto.randomUUID(), item = { ...base(store, "POINTER", "POINTER", "指示", at), color: store.me.color };
    const show = (position: Vec) => store.preview(id, [{ ...item, position, radius: 9 / store.view.scale }]), stop = () => store.preview(id, null);
    show(at);
    return { move: show, end: stop, cancel: stop };
  }
  private style(layer: string, closed: boolean) {
    const { store } = this, fog = layer === "FOG";
    return fog ? { ...COMMON, fillColor: store.fog.color, fillOpacity: 1, strokeColor: store.fog.color, strokeWidth: store.fog.strokeWidth } : { ...COMMON, fillColor: store.me.color, fillOpacity: closed ? 0.25 : 0, strokeColor: store.me.color, strokeWidth: store.grid.dpi / 20 };
  }
  private draw(kind: string, layer: string, from: Vec): Run {
    const { store, host } = this, id = crypto.randomUUID(), name = layer === "FOG" ? "迷雾" : "绘制", points: Vec[] = [{ x: 0, y: 0 }];
    const start = kind === "pen" ? from : host.snap(from, 1, true, kind === "circle"), item = base(store, kind === "pen" ? "CURVE" : kind === "line" ? "LINE" : "SHAPE", layer, name, start);
    const make = (w: Vec, e: PointerEvent): TableItem => {
      const to = e.altKey ? w : host.snap(w, 1, true, kind === "circle"), x = to.x - start.x, y = to.y - start.y;
      if (kind === "pen") return { ...item, points: [...points], style: { ...this.style(layer, false), tension: 0.5, closed: false } };
      if (kind === "line") return { ...item, startPosition: { x: 0, y: 0 }, endPosition: { x, y }, style: this.style(layer, false) };
      if (kind === "circle") { const d = 2 * Math.hypot(x, y); return { ...item, shapeType: "CIRCLE", width: d, height: d, style: this.style(layer, true) }; }
      return { ...item, position: { x: Math.min(start.x, to.x), y: Math.min(start.y, to.y) }, shapeType: "RECTANGLE", width: Math.abs(x), height: Math.abs(y), style: this.style(layer, true) };
    };
    const add = (w: Vec) => { const p = { x: w.x - start.x, y: w.y - start.y }, last = points[points.length - 1]; if (Math.hypot(p.x - last.x, p.y - last.y) > 5 / store.view.scale) points.push(p); };
    return {
      move: (w, e) => { if (kind === "pen") add(w); store.preview(id, [make(w, e)]); },
      end: (w, e) => {
        const made = make(w, e);
        if (kind === "pen" ? points.length > 1 : made.width && made.height || made.endPosition && (made.endPosition.x || made.endPosition.y)) store.add([made]);
        store.preview(id, null);
      },
      cancel: () => store.preview(id, null),
    };
  }
  private polygonItem(points: Vec[], closed: boolean): TableItem {
    const o = points[0];
    return { ...base(this.store, "CURVE", "FOG", "迷雾", o), points: points.map(p => ({ x: p.x - o.x, y: p.y - o.y })), style: { ...this.style("FOG", true), tension: 0, closed } };
  }
  private previewPolygon(world: Vec): void { this.store.preview("polygon", [{ ...this.polygonItem([...this.polygon, this.host.snap(world, 1, true, false)], false), id: "table/polygon" }]); }
  private finishPolygon(): void {
    const points = this.polygon.filter((p, i, all) => !i || p.x !== all[i - 1].x || p.y !== all[i - 1].y);
    if (points.length > 2) this.store.add([this.polygonItem(points, true)]);
    this.dropPolygon();
  }
  dropPolygon(): void { if (this.polygon.length) { this.polygon = []; this.store.preview("polygon", null); } }

  duplicate(items: TableItem[], shift: number): void {
    const ids = new Map(items.map(i => [i.id, crypto.randomUUID()])), now = Date.now();
    const copies = items.map((i, n) => ({ ...structuredClone(i), id: ids.get(i.id)!, zIndex: now + n, createdUserId: this.store.me.id, position: { x: i.position.x + shift, y: i.position.y + shift }, attachedTo: i.attachedTo && (ids.get(i.attachedTo) ?? i.attachedTo) }));
    for (const c of copies) if (!c.attachedTo) delete c.attachedTo;
    this.store.add(copies);
    this.store.select(copies.map(c => c.id));
  }

  // ---------- keyboard ----------
  private key(e: KeyboardEvent, down: boolean): void {
    const { host, store } = this, typing = (e.target as HTMLElement).closest?.("input, textarea, select, [contenteditable]");
    if (typing) return;
    if (e.code === "Space") { this.space = down; e.preventDefault(); }
    if (!this.native) host.modeEvent(down ? "KEY_DOWN" : "KEY_UP", { key: e.key, code: e.code, repeat: e.repeat, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey });
    if (!down || e.repeat) return;
    const items = this.selected(), key = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (key === "z") { e.preventDefault(); store.undo(); }
      if (key === "c" && items.length) this.clipboard = structuredClone(items);
      if (key === "v" && this.clipboard.length) this.duplicate(this.clipboard, store.grid.dpi);
      if (key === "d" && items.length) { e.preventDefault(); this.duplicate(items, store.grid.dpi); }
      return;
    }
    if (key === "escape") { this.abort(); this.dropPolygon(); this.ui.closeMenu(); if (this.native) store.select([]); return; }
    if (key === "enter" && this.polygon.length) return this.finishPolygon();
    if (key === "delete" || key === "backspace") return store.remove(items.map(i => i.id));
    if (e.altKey) return;
    const native = NATIVE_TOOLS.find(t => t.key === key && (!t.gm || store.gm));
    if (native) return host.setTool(native.id);
    const same = (r: { data: any }) => r.data.shortcut?.toLowerCase() === key;
    for (const [id, r] of host.modesOf()) if (same(r)) return host.setMode(id);
    for (const [id, r] of host.actions) if (same(r) && host.icon(r)) return host.clickAction(id, `action-${id}`);
    for (const [id, r] of host.tools) if (same(r) && host.icon(r)) return host.setTool(id);
  }
}
