import OBR from "@owlbear-rodeo/sdk";
import { render } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { BC_ACCOUNT_CHANGED, roomLinked } from "../../cloud";
import { bindPanelDrag } from "../../utils/panelDrag";
import { PANEL_IDS } from "../../utils/panelLayout";
import { parseStatInput, patchBubbles } from "../../utils/statEdit";
import { initial } from "../../workbench/inventory";
import { readResources } from "../resourceTracker/storage";
import { textColorFor } from "../statusTracker/types";
import { openTerm } from "../glossary";
import { itemAction } from "./actions";
import { consume, openBags, ownBag } from "./bags";
import { speedOf, spent } from "./combat";
import { Art } from "./art";
import { actionGlyph } from "./glyph-map";
import { decksOf, isPassive, keyed, moveTo, ownerOf, readLayout, readLock, saveLayout, saveLock, type Deck, type Entry, type Layout, type Spot } from "./hotbar";
import { Glyph } from "./icons";
import { send, useBarState, useReady, useUnit } from "./page";
import { barRows, GAP, MAX_ROWS, PHONE, SLOT } from "./size";
import { BC_AIM, type Action, type Cost, type Target, type Tip, type Unit } from "./types";
import { slotResource, slots, type Slot } from "./unit";
import "./bar.css";

type View = "all" | "weapon" | "spell" | "class" | "item" | "passive" | "custom";
const VIEWS: [View, string, string][] = [["all", "全部", "swords-emblem"], ["weapon", "武器", "crossed-swords"], ["spell", "法术", "spell-book"], ["class", "职业", "embrassed-energy"], ["item", "物品", "round-potion"], ["passive", "被动", "scroll-unfurled"], ["custom", "自定义", "pentagram-rose"]];
const COSTS = { action: "动作", bonus: "附赠动作", reaction: "反应" } as const;
const ROMAN = ["戏法", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX"], CELL = SLOT + GAP;
const inView: Record<Exclude<View, "all" | "custom">, (a: Action) => boolean> = {
  weapon: a => a.group === "weapon", spell: a => a.group === "spell", class: a => a.group === "feature" && !isPassive(a), item: a => a.group === "item", passive: isPassive,
};
let dragging = false;
const still = (e: TouchEvent) => { if (dragging) e.preventDefault(); };
// 挂在格子本身，切换分页卸载格子后仍能收到触摸事件
const holdStill = (el: HTMLElement | null) => el?.addEventListener("touchmove", still, { passive: false });
interface Filter { cost?: Cost; level?: number }
interface Drag { entry: Entry; from: number | null; x: number; y: number }

function Hp({ unit }: { unit: Unit }) {
  const [edit, setEdit] = useState(false), { hp, maxHp, tempHp } = unit;
  const save = (value: string) => {
    setEdit(false);
    const next = value.trim() && parseStatInput(value, hp ?? 0);
    if (typeof next === "number") void patchBubbles(unit.id, { health: Math.max(0, next), "max health": maxHp || next });
  };
  if (edit) return <span class="hp"><input aria-label="生命值" placeholder="-5 或 12" ref={el => el?.focus()} onBlur={e => save(e.currentTarget.value)} onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setEdit(false); }} /></span>;
  return <button class="hp" title="修改生命值" aria-label="修改生命值" onClick={() => setEdit(true)}><b>{hp ?? "—"}</b>/{maxHp || "—"}{tempHp ? <i>+{tempHp}</i> : null}</button>;
}

const TargetLine = ({ target }: { target: Target }) => <div class={`target${target.bad ? " bad" : ""}`}>
  {target.image && <img src={target.image} alt="" />}<b>{target.name}</b>
  {target.maxHp ? <span class="foe"><i style={{ width: `${Math.max(0, Math.min(1, (target.hp ?? 0) / target.maxHp)) * 100}%` }} /><u>{target.hp}/{target.maxHp}</u></span> : null}
  <span>{target.text}</span>
</div>;

/** Fades the last row while more rows wait below. */
function watchEnd(cells: HTMLElement | null) {
  if (!cells) return;
  const box = cells.parentElement!.classList.contains("deck") ? cells.parentElement! : cells;
  const mark = () => box.classList.toggle("more", box.scrollTop + box.clientHeight < box.scrollHeight - 4);
  box.onscroll = mark;
  requestAnimationFrame(mark);
}

function useWidth(ref: { current: HTMLElement | null }, on: unknown): number {
  const [width, set] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const watch = new ResizeObserver(([e]) => set(e.contentRect.width));
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [on]);
  return width;
}

function Bar({ gm }: { gm: boolean }) {
  const state = useBarState(), shown = useUnit(state?.unitId ?? null), unit = shown?.unit, owner = unit ? ownerOf(unit) : "";
  const [layout, setLayout] = useState<Layout>(() => readLayout("")), [view, setView] = useState<View>("all"), [filter, setFilter] = useState<Filter>({}), [locked, setLocked] = useState(readLock), [linked, setLinked] = useState(false);
  const [lit, setLit] = useState<Action | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null), [spot, setSpot] = useState<Spot | null>(null), [split, setSplit] = useState<{ common: number; item: number } | null>(null);
  const grip = useRef<HTMLDivElement>(null), mid = useRef<HTMLDivElement>(null), root = useRef<HTMLDivElement>(null), moved = useRef(false), timer = useRef(0), docs = useMemo(openBags, []);
  const width = useWidth(mid, !unit), rows = barRows(), phone = innerWidth < PHONE;

  useEffect(() => grip.current ? bindPanelDrag(grip.current, PANEL_IDS.battleBar) : undefined, [!unit]);
  useEffect(() => { setLayout(readLayout(owner)); setFilter({}); }, [owner]);
  useEffect(() => {
    const check = () => void roomLinked().then(setLinked);
    check();
    const offs = [OBR.broadcast.onMessage(BC_ACCOUNT_CHANGED, check), OBR.room.onMetadataChange(check)];
    return () => offs.forEach(off => off());
  }, []);
  const holder = useRef(unit);
  holder.current = unit;
  useEffect(() => OBR.broadcast.onMessage(BC_AIM, e => {
    const { used, name, unitId } = e.data as { used?: string; name: string; unitId: string }, now = holder.current;
    if (used && now?.id === unitId) void consume(docs, now, gm, used, name).catch(error => { console.warn("[battle] item not spent", error); void OBR.notification.show("物品数量没有更新", "WARNING"); });
  }), [gm]);

  const entries = useMemo(() => {
    if (!unit) return [];
    const bag = ownBag(unit), items = bag ? initial(bag).items.filter(i => i.kind === "item" && i.quantity > 0).flatMap(i => { const action = itemAction(i); return action ? [{ action, count: i.quantity }] : []; }) : [];
    return keyed([...unit.actions.map(action => ({ action })), ...items]);
  }, [unit]);

  if (!state || !unit || !shown) return null;
  const { rules } = shown, pool = slots(unit), speed = speedOf(unit, rules), left = Math.max(0, speed - unit.turn.moved);
  const mine = !state.inCombat || !state.activeId || state.activeId === unit.id, ratio = unit.maxHp ? Math.max(0, Math.min(1, (unit.hp ?? 0) / unit.maxHp)) : 0, around = 2 * Math.PI * 47;
  const byKey = new Map(entries.map(e => [e.key, e])), decks = decksOf(entries, layout), aimed = entries.find(e => e.action.id === state.aim)?.action;
  const change = (next: Layout) => { setLayout(next); saveLayout(owner, next); };

  const rankOf = (a: Action): Slot | null => a.level ? (filter.level && filter.level >= a.level ? pool.find(s => s.level === filter.level) : pool.find(s => s.level >= a.level! && s.current > 0) ?? pool.find(s => s.level === a.level)) ?? null : null;
  const why = (a: Action): string | undefined => {
    const rank = rankOf(a);
    return (state.inCombat && !mine && !gm ? "还没轮到你" : null) ?? spent(unit, a, state.inCombat) ?? (a.stock && !linked ? "登录后可使用背包物品" : null) ?? (rank && !rank.current ? "法术位已用完" : null) ?? undefined;
  };
  const passes = (a: Action) => (!filter.cost || a.cost === filter.cost) && (filter.level === undefined || a.group === "spell" && (filter.level ? !!a.level && a.level <= filter.level : !a.level));

  const point = (el: HTMLElement | null, make: (x: number) => Tip, about?: Action) => {
    clearTimeout(timer.current);
    setLit(el && about ? about : null);
    if (!el) { timer.current = window.setTimeout(() => send({ kind: "tip", tip: null }), 90); return; }
    const box = el.getBoundingClientRect();
    timer.current = window.setTimeout(() => send({ kind: "tip", tip: make(box.left + box.width / 2) }), 160);
  };
  const about = (a: Action) => (x: number): Tip => ({ x, action: a, level: rankOf(a)?.level, why: why(a) });
  const hide = () => { clearTimeout(timer.current); send({ kind: "tip", tip: null }); };
  const use = (a: Action) => {
    if (moved.current) return;
    if (isPassive(a)) return openTerm(a.name);
    if (why(a)) return;
    hide();
    const rank = rankOf(a);
    send({ kind: "aim", unitId: unit.id, action: a, ...(rank && { level: rank.level }) });
  };

  const spotAt = (x: number, y: number): Spot | null => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-deck],[data-set]");
    return !el ? null : el.dataset.set ? { set: el.dataset.set as "melee" | "ranged" } : { deck: el.dataset.deck as Deck | "custom", index: Number(el.dataset.index) };
  };
  const fits = (entry: Entry, to: Spot | null) => !!to && (!("set" in to) || entry.action.kind === "attack" && (to.set === "melee" ? !!entry.action.reach : !!entry.action.range));
  const grab = (down: PointerEvent, entry: Entry, from: number | null) => {
    moved.current = false;
    if (down.button || locked) return;
    const source = down.currentTarget as HTMLElement, start = { x: down.clientX, y: down.clientY }, touch = down.pointerType === "touch";
    let live = false, tab = 0, over = "", base = layout;
    const begin = (x: number, y: number) => { live = moved.current = dragging = true; hide(); root.current!.setPointerCapture(down.pointerId); setDrag({ entry, from, x, y }); };
    const hold = touch ? window.setTimeout(() => { begin(start.x, start.y); point(source, about(entry.action)); }, 320) : 0;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      if (!live) {
        if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < 6) return;
        if (touch) return stop();
        begin(e.clientX, e.clientY);
      }
      if (touch && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 12) hide();
      setDrag({ entry, from, x: e.clientX, y: e.clientY });
      const to = spotAt(e.clientX, e.clientY);
      setSpot(fits(entry, to) ? to : null);
      const name = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-view]")?.dataset.view ?? "";
      if (name !== over) { over = name; clearTimeout(tab); if (name === "custom" || name === "all") tab = window.setTimeout(() => { setFilter({}); setView(name); }, 280); }
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      if (live) { const to = spotAt(e.clientX, e.clientY); if (!to || fits(entry, to)) change(moveTo(base, decksOf(entries, base), entry.key, from, to)); }
      stop();
    };
    const stop = () => {
      dragging = false;
      if (touch) hide();
      clearTimeout(hold); clearTimeout(tab); setDrag(null); setSpot(null);
      removeEventListener("pointermove", move); removeEventListener("pointerup", up); removeEventListener("pointercancel", stop);
      // 松手后的 click 晚一拍到达
      setTimeout(() => { moved.current = false; }, 0);
    };
    addEventListener("pointermove", move); addEventListener("pointerup", up); addEventListener("pointercancel", stop);
  };

  const total = Math.max(3, Math.floor((width - 2 * 13) / CELL));
  const want = split ?? layout.cols ?? { common: Math.min(5, Math.round(total * 0.3)), item: Math.min(3, Math.round(total * 0.2)) };
  const common = Math.max(1, Math.min(want.common, total - 2)), item = Math.max(1, Math.min(want.item, total - common - 1)), cols = { common, class: total - common - item, item };
  const slide = (down: PointerEvent, side: "common" | "item") => {
    down.preventDefault();
    const el = down.currentTarget as HTMLElement, x = down.screenX;
    let last = { common, item };
    el.setPointerCapture(down.pointerId);
    const move = (e: PointerEvent) => {
      const by = Math.round((e.screenX - x) / CELL);
      last = side === "common" ? { item, common: Math.max(1, Math.min(total - item - 1, common + by)) } : { common, item: Math.max(1, Math.min(total - common - 1, item - by)) };
      setSplit(last);
    };
    const end = () => { el.removeEventListener("pointermove", move); el.removeEventListener("lostpointercapture", end); setSplit(null); change({ ...layout, cols: last }); };
    el.addEventListener("pointermove", move); el.addEventListener("lostpointercapture", end);
  };
  const stretch = async (down: PointerEvent) => {
    down.preventDefault();
    const el = down.currentTarget as HTMLElement, x = down.screenX, from = innerWidth;
    let next = from;
    el.setPointerCapture(down.pointerId);
    const max = await OBR.viewport.getWidth() - 24;
    const move = (e: PointerEvent) => {
      const wide = Math.max(740, Math.min(max, from + Math.round((e.screenX - x) / CELL) * CELL));
      if (wide !== next) void OBR.popover.setWidth("com.obr-suite/battle/bar", next = wide);
    };
    const end = () => { el.removeEventListener("pointermove", move); el.removeEventListener("lostpointercapture", end); if (next !== from) send({ kind: "size", width: next }); };
    el.addEventListener("pointermove", move); el.addEventListener("lostpointercapture", end);
  };

  const face = (entry: Entry) => { const [icon, color] = actionGlyph(entry.action); return <span class="tile" style={{ "--c": color } as any}><Art name={entry.action.name} english={entry.action.english} icon={icon} color={color} /></span>; };
  const cell = (entry: Entry | undefined, index: number, deck?: Deck | "custom") => {
    const over = spot && "deck" in spot && spot.deck === deck && spot.index === index, data = deck ? { "data-deck": deck, "data-index": index } : {};
    if (!entry) return <span key={`empty${index}`} class={`slot hollow${over ? " over" : ""}`} {...data} />;
    const a = entry.action, block = why(a), rank = rankOf(a);
    return <button ref={holdStill} key={deck === "custom" ? `${index}` : entry.key} {...data} aria-label={a.name} aria-disabled={!!block} class={`slot${state.aim === a.id ? " on" : ""}${block ? " out" : ""}${over ? " over" : ""}${drag?.entry.key === entry.key ? " held" : ""}`}
      onPointerDown={e => grab(e, entry, deck === "custom" ? index : null)} onPointerEnter={e => { if (e.pointerType === "mouse" && !drag) point(e.currentTarget, about(a), a); }} onPointerLeave={() => point(null, about(a))} onFocus={e => { if (e.currentTarget.matches(":focus-visible")) point(e.currentTarget, about(a), a); }} onBlur={() => point(null, about(a))}
      onContextMenu={e => { e.preventDefault(); if (!moved.current) { hide(); openTerm(a.name); } }} onClick={() => use(a)}>
      {face(entry)}{a.cost !== "free" && <i class={`gem ${a.cost}`} />}{a.level ? <em class={rank && rank.level > a.level ? "up" : ""}>{ROMAN[rank && rank.level > a.level ? rank.level : a.level]}</em> : null}{entry.count && entry.count > 1 ? <b>{entry.count}</b> : null}
    </button>;
  };
  const grid = (list: (Entry | undefined)[], wide: number, deck?: Deck | "custom") => {
    const size = Math.max(wide * rows, Math.ceil((list.length + (deck === "custom" ? 1 : 0)) / wide) * wide);
    return <div class="cells" style={{ gridTemplateColumns: `repeat(${wide}, ${SLOT}px)` }} ref={watchEnd}>{Array.from({ length: size }, (_, i) => cell(list[i], i, deck))}</div>;
  };
  const filtered = !!filter.cost || filter.level !== undefined, wideAll = Math.max(1, Math.floor(width / CELL));

  const body = () => {
    if (filtered) return grid(entries.filter(e => passes(e.action) && (view === "all" || view === "custom" ? !isPassive(e.action) : inView[view](e.action))), wideAll);
    if (view === "custom") return grid(Array.from({ length: layout.custom.length }, (_, i) => byKey.get(layout.custom[i] ?? "")), wideAll, "custom");
    if (view === "spell") {
      const list = entries.filter(e => inView.spell(e.action)), levels = [...new Set(list.map(e => e.action.level ?? 0))].sort((a, b) => a - b);
      return <div class="ranks">{levels.map(l => { const own = list.filter(e => (e.action.level ?? 0) === l); return <section key={l}><h2 class="serif">{ROMAN[l]}</h2><div class="cells" style={{ gridTemplateRows: `repeat(${rows}, ${SLOT}px)`, gridAutoFlow: "column" }}>{own.map((e, i) => cell(e, i))}</div></section>; })}</div>;
    }
    if (view !== "all") return grid(entries.filter(e => inView[view](e.action)), wideAll);
    if (phone) return grid([...decks.common, ...decks.class, ...decks.item], wideAll);
    return <div class="decks">
      <div class="deck">{grid(decks.common, cols.common, "common")}</div><div class="rail" role="separator" aria-label="调整分区宽度" onPointerDown={e => slide(e, "common")} />
      <div class="deck">{grid(decks.class, cols.class, "class")}</div><div class="rail" role="separator" aria-label="调整分区宽度" onPointerDown={e => slide(e, "item")} />
      <div class="deck">{grid(decks.item, cols.item, "item")}</div>
    </div>;
  };

  const weapons = entries.filter(e => e.action.group === "weapon" && e.action.kind === "attack");
  const armed = (["melee", "ranged"] as const).map(set => ({ set, entry: byKey.get(layout.sets[set] ?? "") ?? weapons.find(e => set === "melee" ? !!e.action.reach : !e.action.reach && !!e.action.range) ?? (set === "ranged" ? weapons.find(e => e.action.range) : undefined) }));
  const card = unit.card, classes = (card?.classes ?? []).filter((c: any) => c?.name).map((c: any) => `${c.name} ${c.level ?? ""}`.trim()).join(" / ");
  const sheet = (x: number): Tip => ({ x, sheet: {
    name: unit.name, image: unit.image, note: [card?.identity?.race?.name, classes, (card?.classes ?? []).map((c: any) => c?.subclass).filter(Boolean).join("、")].filter(Boolean).join(" · ") || (unit.side === "party" ? "同伴" : "敌人"),
    hp: unit.hp, maxHp: unit.maxHp, tempHp: unit.tempHp, abilities: unit.abilities, saves: unit.saves, statuses: unit.statuses,
    facts: [["护甲等级", `${unit.ac}`], ["速度", `${speed} 尺`], ["法术豁免 DC", pool.length || unit.dc > 10 ? `${unit.dc}` : ""], ["被动察觉", `${unit.perception + 10}`], ["负重", unit.load ? `${Math.round(unit.load.weight)}/${unit.load.max} 磅` : ""], ["每动作攻击", unit.attacks > 1 ? `${unit.attacks} 次` : ""], ["抗性", unit.resist.join("、")], ["免疫", unit.immune.join("、")], ["易伤", unit.vulnerable.join("、")]].filter(f => f[1]) as [string, string][],
  } });
  const extras = readResources(unit.item).filter(r => r.max > 0 && !r.unlimited && !pool.some(s => slotResource([r], s.level)));
  const levels = aimed?.level ? pool.filter(s => s.level >= aimed.level! && s.current > 0) : [];
  const step = Math.min(left, state.move ?? 0), using = aimed?.level ? pool.find(s => s.level === (state.level ?? aimed.level)) : undefined, over = !!unit.load && unit.load.weight > unit.load.max;
  const views = VIEWS.filter(([v]) => v === "all" || v === "custom" || entries.some(e => inView[v](e.action)));

  return <div class={`bar${drag ? " dragging" : ""}${rows === 1 ? " low" : ""}`} ref={root}>
    <div class="frame" />
    <div class="grip" ref={grip} title="拖动移动战斗栏" />
    <div class="who">
      <div class="face" onPointerEnter={e => { if (!drag && e.pointerType === "mouse") point(e.currentTarget, sheet); }} onPointerLeave={() => point(null, sheet)} onClick={e => { const el = e.currentTarget; point(el, sheet); }}>
        <img src={unit.image} alt="" />
        <svg viewBox="0 0 104 104"><circle cx="52" cy="52" r="47" class="ring" /><circle cx="52" cy="52" r="47" class="life" style={{ stroke: ratio > 0.5 ? "#b3322a" : ratio > 0.25 ? "#c2571f" : "#e2361f" }} stroke-dasharray={`${around * ratio} ${around}`} /><circle cx="52" cy="52" r="51" class="rim" /><circle cx="52" cy="52" r="42.500" class="rim" /></svg>
        <span class="ac serif" title="护甲等级">{unit.ac}</span>
        {unit.statuses.some(s => s.name === "专注") && <span class="focus" title="专注"><Glyph name="concentration-orb" /></span>}
        <Hp unit={unit} />
      </div>
      <div class="id">
        <h1 class="serif" title={unit.name}>{unit.name}</h1>
        <p>{classes || (unit.side === "party" ? "同伴" : "敌人")}</p>
        <div class="sets">{armed.map(({ set, entry }) => <div key={set} data-set={set} class={`set${spot && "set" in spot && spot.set === set ? " over" : ""}`} title={entry ? undefined : set === "melee" ? "近战武器" : "远程武器"}>{entry ? cell(entry, 0) : <span class="slot hollow"><Glyph name={set === "melee" ? "crossed-swords" : "pocket-bow"} /></span>}</div>)}</div>
      </div>
      <div class="states">{unit.statuses.filter(s => s.name !== "专注").slice(0, 6).map(s => <button key={s.id} title={`${s.name}${s.rounds ? `，剩 ${s.rounds} 轮` : ""}`} style={{ background: s.color, color: textColorFor(s.color) }} onClick={() => openTerm(s.name)}>{s.name.slice(0, 2)}{s.rounds ? <i>{s.rounds}</i> : null}</button>)}</div>
    </div>
    <div class="band">
      {state.waiting ? <div class="target"><Glyph name="hourglass" /><b>等待反应…</b></div> : aimed && !drag ? <div class="aim">
        {levels.length > 1 && <div class="ups" role="group" aria-label="施法环阶">{levels.map(s => <button key={s.level} class={(state.level ?? aimed.level) === s.level ? "on" : ""} aria-label={`以 ${s.level} 环施放`} onClick={() => send({ kind: "aim", unitId: unit.id, action: aimed, level: s.level })}>{ROMAN[s.level]}</button>)}</div>}
        {aimed.cost !== "free" && <i class={`gem big ${aimed.cost} spend`} title={`消耗${COSTS[aimed.cost]}`} />}{using && <span class="pips" title={`消耗 ${using.level} 环法术位`}>{Array.from({ length: using.max }, (_, i) => <i key={i} class={i === using.current - 1 ? "spend" : i < using.current ? "" : "off"} />)}</span>}
        <b class="gold">{aimed.name}</b>{state.target ? <TargetLine target={state.target} /> : <span>选择目标</span>}
        <button class="cut" aria-label="取消" title="取消 (Esc)" onClick={() => send({ kind: "cancel" })}>×</button>
      </div> : <>
        {(["action", "bonus", "reaction"] as const).map(k => { const off = unit.turn[k] && !(k === "action" && unit.turn.attacks); return <button key={k} class={`res${filter.cost === k ? " on" : ""}`} aria-label={COSTS[k]} aria-pressed={filter.cost === k} title={`${COSTS[k]}${off ? "已用" : ""}\n点击筛选，右键切换已用`}
          onClick={() => setFilter(filter.cost === k ? {} : { cost: k })} onContextMenu={e => { e.preventDefault(); send({ kind: "turn", unitId: unit.id, patch: { [k]: !unit.turn[k], ...(k === "action" && { attacks: 0 }) } }); }}><i class={`gem big ${k}${off ? " used" : lit?.cost === k ? " spend" : ""}`} /></button>; })}
        {pool.length > 0 && <hr />}
        {pool.map(s => <button key={s.level} class={`res${filter.level === s.level ? " on" : ""}`} aria-label={`${s.level} 环，剩余 ${s.current}/${s.max}`} title={`${s.level} 环法术位 ${s.current}/${s.max}`} onClick={() => setFilter(filter.level === s.level ? {} : { level: s.level })}><em class="serif">{ROMAN[s.level]}</em><span class="pips">{Array.from({ length: s.max }, (_, i) => <i key={i} class={i >= s.current ? "off" : i === s.current - 1 && lit && rankOf(lit)?.level === s.level ? "spend" : ""} />)}</span></button>)}
        {extras.length > 0 && <hr />}
        {extras.slice(0, 3).map(r => <span key={r.id} class="res extra" title={`${r.name} ${r.current}/${r.max}`}><u>{r.name}</u>{r.current}/{r.max}</span>)}
      </>}
    </div>
    <div class="steps" title="移动力"><i style={{ width: `${speed ? left / speed * 100 : 0}%` }} />{state.inCombat && step > 0 && <i class="spend" style={{ left: `${(left - step) / speed * 100}%`, width: `${step / speed * 100}%` }} />}<span><Glyph name="walking-boot" />{state.move ? `移动 ${Math.round(state.move)} 尺${state.inCombat ? `，剩 ${Math.round(left - step)}/${speed}` : ""}` : `${Math.round(left)}/${speed} 尺`}</span></div>
    <div class={`mid${view === "spell" && !filtered ? " wide" : ""}`} ref={mid} style={{ "--tall": `${rows * CELL - GAP}px` } as any} onWheel={e => { if (view === "spell" && !filtered) e.currentTarget.scrollLeft += e.deltaY || e.deltaX; }}>{body()}</div>
    <div class="foot-row">
      <nav role="tablist" aria-label="类型">{views.map(([v, name, icon]) => <button key={v} role="tab" data-view={v} aria-selected={view === v} class={view === v ? "on" : ""} onClick={() => { setView(v); setFilter({}); }}><Glyph name={icon} /><span>{name}</span></button>)}</nav>
      <div class="fine">
        <button title="减少一行" aria-label="减少一行" disabled={rows <= 1} onClick={() => send({ kind: "size", rows: rows - 1 })}>−</button>
        <button title="增加一行" aria-label="增加一行" disabled={rows >= MAX_ROWS} onClick={() => send({ kind: "size", rows: rows + 1 })}>+</button>
        <button title="恢复默认布局" aria-label="恢复默认布局" onClick={() => change({ decks: {}, custom: view === "custom" ? [] : layout.custom, sets: {} })}><Glyph name="anticlockwise-rotation" /></button>
        <button title={locked ? "解锁布局" : "锁定布局"} aria-label={locked ? "解锁布局" : "锁定布局"} aria-pressed={locked} class={locked ? "on" : ""} onClick={() => { setLocked(!locked); saveLock(!locked); }}><Glyph name={locked ? "padlock" : "padlock-open"} /></button>
      </div>
    </div>
    <div class="turn">
      <button class="end serif" disabled={state.inCombat && !mine} aria-label={state.inCombat ? "结束回合" : "移动与攻击"} onClick={() => send(state.inCombat ? { kind: "end-turn" } : { kind: "tool" })}>{state.inCombat ? <span>结束<br />回合</span> : <Glyph name="walking-boot" />}</button>
      <div class="tools">
        <button class={state.tool ? "on" : ""} title="移动与攻击 (Y)" aria-label={state.inCombat ? "移动与攻击" : "战斗工具"} onClick={() => send({ kind: "tool" })}><Glyph name="crosshair" /></button>
        <button class={over ? "alarm" : ""} title={over ? "背包（超重）" : "背包"} aria-label="背包" onClick={() => send({ kind: "panel", panel: "bag" })}><Glyph name="knapsack" /></button>
        {unit.card && <button title="法表" aria-label="法表" onClick={() => send({ kind: "panel", panel: "spells" })}><Glyph name="spell-book" /></button>}
        <button title="检定" aria-label="检定" onClick={() => send({ kind: "panel", panel: "check" })}><Glyph name="dice-twenty-faces-twenty" /></button>
        <button title="战斗记录" aria-label="战斗记录" onClick={() => send({ kind: "panel", panel: "log" })}><Glyph name="tied-scroll" /></button>
        {gm && <button title="造成伤害" aria-label="造成伤害" onClick={() => send({ kind: "panel", panel: "damage" })}><Glyph name="fire-bomb" /></button>}
        {gm && <button title="主持人" aria-label="主持人" onClick={() => send({ kind: "panel", panel: "master" })}><Glyph name="crown" /></button>}
      </div>
    </div>
    <div class="edge" role="separator" aria-label="调整战斗栏宽度" title="拖动调整宽度" onPointerDown={e => void stretch(e)} />
    {drag && <div class="ghost" style={{ left: drag.x, top: drag.y }}>{face(drag.entry)}</div>}
  </div>;
}

addEventListener("keydown", e => { if (e.key === "Escape") send({ kind: "cancel" }); });
function App() {
  const ready = useReady(), [gm, setGm] = useState<boolean | null>(null);
  useEffect(() => { if (ready) void OBR.player.getRole().then(r => setGm(r === "GM")); }, [ready]);
  return gm === null ? null : <Bar gm={gm} />;
}
render(<App />, document.getElementById("root")!);
