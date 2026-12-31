import OBR from "@owlbear-rodeo/sdk";
import { render } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { BC_ACCOUNT_CHANGED, cloudSession } from "../../cloud";
import { startSceneSync } from "../../state";
import { bindPanelDrag } from "../../utils/panelDrag";
import { PANEL_IDS } from "../../utils/panelLayout";
import { initial, type InventoryDefinition } from "../../workbench/inventory";
import { stockWeight, type Container, type Stock } from "../../workbench/inventory-model";
import { openAccount } from "../account";
import { flatten, itemAction } from "./actions";
import { stripTagsToText } from "../dice/tags";
import { BAG_CHANGED, bagCommand, bagsLinked, bagsOf, openBags, ownBag, publicBag, readBoxes } from "./bags";
import { attackLine, displaced, kindOf, rawOf, shelfOf, slotOf, twoHanded, type Shelf, type Slot } from "./gear";
import { Art } from "./art";
import { itemGlyph } from "./glyph-map";
import { Glyph } from "./icons";
import { send, useBarState, useReady, useUnit } from "./page";
import { Choices, Head, ItemFinder, Stepper } from "./parts";
import { PHONE } from "./size";
import { isUnit, loadUnits, readWorld } from "./unit";
import { readPlugins, rulesOf } from "./rules";
import "./bar.css";

const COINS: Record<string, [string, string]> = { pp: ["铂", "#dfe6ee"], gp: ["金", "#e2b647"], ep: ["琥珀金", "#c9c48e"], sp: ["银", "#b9bec6"], cp: ["铜", "#b8733f"] };
const SHELVES: (readonly [Shelf, string])[] = [["all", "全部"], ["weapon", "武器"], ["worn", "穿戴"], ["consumable", "消耗品"], ["misc", "杂物"]];
const DOLL: [Slot, number, string, string][] = [["head", 0, "头部", "visored-helm"], ["neck", 0, "颈部", "gem-pendant"], ["cloak", 0, "披风", "cloak"], ["armor", 0, "护甲", "breastplate"], ["hands", 0, "手部", "gloves"], ["feet", 0, "足部", "leather-boot"], ["ring", 0, "戒指", "ring"], ["ring", 1, "戒指", "ring"], ["melee", 0, "主手", "crossed-swords"], ["melee", 1, "副手", "round-shield"], ["ranged", 0, "远程", "pocket-bow"], ["ranged", 1, "远程副手", "quiver"]];
type View = "gear" | "bag" | "stash";

function describe(row: Stock, card: any): { line: string; text: string } {
  const raw = rawOf(row), hit = row.kind === "item" ? attackLine(row, card) : null, value = Number(raw.value) / 100;
  const facts = [hit && `${hit.attack_bonus} 命中 · ${hit.damage} ${hit.damage_type}`, hit?.properties, raw.ac && `护甲 ${raw.type?.startsWith("S") ? "+" : ""}${raw.ac}`, row.unitWeight && `${row.unitWeight} 磅`, value > 0 && `${value} 金币`, row.attuned && "已同调"];
  return { line: facts.filter(Boolean).join(" · "), text: stripTagsToText(flatten(row.entry?.entries)) };
}

function Bag() {
  useEffect(startSceneSync, []);
  const state = useBarState(), shown = useUnit(state?.unitId ?? null), unit = shown?.unit, phone = innerWidth < PHONE;
  const [gm, setGm] = useState<boolean | null>(null), [linked, setLinked] = useState(false), [boxes, setBoxes] = useState<Record<string, Container>>({}), [pick, setPick] = useState<{ box: string; id: string } | null>(null), [hover, setHover] = useState<Stock | null>(null);
  const [count, setCount] = useState(1), [error, setError] = useState(""), [busy, setBusy] = useState(false), [over, setOver] = useState(""), [shelf, setShelf] = useState<Shelf>("all"), [text, setText] = useState(""), [adding, setAdding] = useState(false), [view, setView] = useState<View>("bag"), [friends, setFriends] = useState<InventoryDefinition[]>([]);
  const head = useRef<HTMLElement>(null), publicId = publicBag(), docs = useMemo(openBags, []), defs = bagsOf(unit), ownId = ownBag(unit)?.id ?? null;

  const refresh = async (force = false) => {
    if (!linked) return setBoxes(Object.fromEntries(defs.map(d => [d.id, initial(d)])));
    try { setBoxes(force ? await readBoxes(docs, defs, !!gm) : (await docs.view(defs, !!gm, publicId)).containers as Record<string, Container>); setError(""); }
    catch (e) { setError((e as Error).message); }
  };
  useEffect(() => bindPanelDrag(head.current!, PANEL_IDS.battleBag), []);
  useEffect(() => {
    const check = async () => setLinked(await bagsLinked());
    void OBR.player.getRole().then(r => setGm(r === "GM"));
    void check();
    const offs = [OBR.broadcast.onMessage(BC_ACCOUNT_CHANGED, () => void check()), OBR.room.onMetadataChange(() => void check())];
    return () => offs.forEach(off => off());
  }, []);
  useEffect(() => { if (gm !== null) void refresh(); }, [gm, linked, ownId, unit?.card]);
  useEffect(() => { setPick(null); setHover(null); }, [ownId]);
  useEffect(() => {
    void (async () => {
      const items = (await OBR.scene.items.getItems(isUnit)).filter(i => i.visible), world = await readWorld(), units = await loadUnits(items, world, rulesOf(readPlugins(world.metadata)));
      setFriends([...new Map(units.flatMap(u => { const d = ownBag(u); return d && d.id !== ownId ? [[d.id, { ...d, write: false }] as const] : []; })).values()]);
    })().catch(() => {});
  }, [ownId]);

  const run = async (messages: any[], note: string, to?: InventoryDefinition) => {
    setBusy(true);
    try {
      const all = to ? [...defs, to] : defs, now = to ? await readBoxes(docs, all, !!gm) : boxes;
      await bagCommand(docs, all, now, !!gm, ...messages);
      setPick(null); setError("");
      send({ kind: "note", as: "item", text: note });
    } catch (e) { setError((e as Error).message); }
    await refresh(true).finally(() => setBusy(false));
  };
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => OBR.broadcast.onMessage(BAG_CHANGED, () => { if (!busy) void latest.current(true); }), [busy]);

  const own = ownId ? boxes[ownId] : undefined, mine = own?.items.filter(i => i.kind === "item") ?? [], who = unit?.name ?? "";
  const equip = async (row: Stock, on: boolean) => {
    if (!own || !unit || row.equipped === on) return;
    const off = on ? displaced(mine, row) : [], message = (id: string, equipped: boolean) => ({ action: "update", container: own.id, id, patch: { equipped } });
    await run([...off.map(r => message(r.id, false)), message(row.id, on)], `${who} ${on ? "装备" : "卸下"} ${row.name}${off.length ? `，换下 ${off.map(r => r.name).join("、")}` : ""}`);
  };
  const nameOf = (id: string) => id === publicId ? "公共仓库" : [...defs, ...friends].find(d => d.id === id)?.name ?? "";
  const transfer = (from: string, to: string, row: Stock, quantity: number) => {
    const friend = friends.find(f => f.id === to), what = `${row.name}${quantity > 1 ? ` ×${quantity}` : ""}`;
    if (from !== to) void run([{ action: "transfer", from, to, rows: [{ id: row.id, quantity, newId: crypto.randomUUID() }] }], from === publicId ? `${nameOf(to)} 从公共仓库取走 ${what}` : `${nameOf(from)} 把 ${what} ${to === publicId ? "放入公共仓库" : `交给 ${nameOf(to)}`}`, friend);
  };
  const tidy = () => {
    if (!own) return;
    const order = ["weapon", "worn", "consumable", "misc"], sorted = [...mine].sort((a, b) => order.indexOf(shelfOf(kindOf(a))) - order.indexOf(shelfOf(kindOf(b))) || a.name.localeCompare(b.name, "zh"));
    const held = new Set(own.items.filter(i => i.kind !== "item").map(i => i.slot));
    let slot = 0;
    const positions = sorted.map(r => { while (held.has(slot)) slot++; return { id: r.id, slot: slot++ }; });
    void run([{ action: "move", container: own.id, positions }], `${who} 整理了背包`);
  };
  const drop = (e: DragEvent, box: string, target?: Stock | "wear") => {
    e.preventDefault(); e.stopPropagation(); setOver("");
    let v: { box: string; id: string };
    try { v = JSON.parse(e.dataTransfer!.getData("text/plain")); } catch { return; }
    const row = boxes[v.box]?.items.find(i => i.id === v.id);
    if (!row || busy) return;
    if (target === "wear") { if (v.box === ownId) void equip(row, true); return; }
    if (v.box !== box) return transfer(v.box, box, row, row.quantity);
    if (target && target.id !== row.id) return void run([{ action: "move", container: box, positions: [{ id: row.id, slot: target.slot }, { id: target.id, slot: row.slot }] }], `${who} 整理了背包`);
    if (!target && row.equipped) void equip(row, false);
  };

  const cell = (row: Stock, box: string, extra = "") => <button key={row.id} draggable={linked} aria-label={row.name} class={`cell${pick?.id === row.id && pick.box === box ? " on" : ""}${row.equipped && !extra ? " worn" : ""}${extra}`}
    onDragStart={e => e.dataTransfer!.setData("text/plain", JSON.stringify({ box, id: row.id }))} onDragOver={e => { if (linked && !extra) e.preventDefault(); }} onDrop={e => drop(e, box, row)}
    onPointerEnter={() => setHover(row)} onPointerLeave={() => setHover(null)} onDblClick={() => { if (linked && box === ownId && slotOf(kindOf(row))) void equip(row, !row.equipped); }} onClick={() => { setPick({ box, id: row.id }); setCount(1); }}>
    <Art name={row.name} english={row.entry?.english} icon={itemGlyph(row.name)} color="#e6c88c" />{!extra && <span>{row.name}</span>}{row.quantity > 1 && <b>{row.quantity}</b>}</button>;
  const coins = (box: string) => <div class="coins">{(boxes[box]?.items ?? []).filter(i => i.kind === "currency" && (box === ownId || i.quantity > 0)).sort((a, b) => Object.keys(COINS).indexOf(a.coin!) - Object.keys(COINS).indexOf(b.coin!)).map(i => <button key={i.id} title={i.name} style={{ "--c": COINS[i.coin!]?.[1] } as any} class={pick?.id === i.id && pick.box === box ? "on" : ""} onClick={() => { setPick({ box, id: i.id }); setCount(i.quantity); }}>{i.quantity} {COINS[i.coin!]?.[0]}</button>)}</div>;
  const matches = (row: Stock) => (shelf === "all" || shelfOf(kindOf(row)) === shelf) && (!text.trim() || `${row.name} ${row.entry?.english ?? ""}`.toLowerCase().includes(text.trim().toLowerCase()));
  const zone = (id: string) => ({ class: `zone${over === id ? " over" : ""}`, onDragOver: (e: DragEvent) => { if (linked) { e.preventDefault(); setOver(id); } }, onDragLeave: () => setOver(""), onDrop: (e: DragEvent) => drop(e, id) });

  const picked = pick && boxes[pick.box]?.items.find(i => i.id === pick.id), focus = hover ?? picked, about = focus && focus.kind === "item" ? describe(focus, unit?.card) : null;
  const usable = picked && picked.kind === "item" && itemAction(picked), wearable = picked && slotOf(kindOf(picked)), locked = busy || !linked;
  const weight = own ? stockWeight(own) : 0, max = unit?.load?.max ?? 0, str = unit?.load?.str ?? 10, heavy = weight > max ? "超重，速度降为 5 尺" : weight > str * 10 ? "重载" : weight > str * 5 ? "轻载" : "";
  const worn = (slot: Slot) => mine.filter(i => i.equipped && slotOf(kindOf(i)) === slot);
  const inSlot = (slot: Slot, index: number) => { const rows = worn(slot); if (slot !== "melee") return rows[index]; const shield = rows.find(r => kindOf(r) === "shield"), arms = rows.filter(r => r !== shield); return index ? shield ?? arms[1] : arms[0]; };
  const views: (readonly [View, string])[] = [["gear", "装备"], ["bag", "背包"], ["stash", "公共仓库"]], show = (v: View) => !phone || view === v;

  return <div class="panel col">
    <Head title={who ? `${who} 的背包` : "背包"} panel="bag" handle={head}>{!linked && <button class="btn" onClick={openAccount}>{cloudSession() ? "等待房主登录" : "登录后可管理"}</button>}</Head>
    {error && <div class="error" role="alert">{error}</div>}
    {phone && <Choices label="视图" value={view} options={views} onChange={setView} />}
    <div class={`satchel${own ? "" : " bare"}`}>
      {own && unit && show("gear") && <section class="doll">
        <div class="body">{DOLL.map(([slot, i, name, icon]) => { const row = inSlot(slot, i), main = i && !row ? inSlot(slot, 0) : undefined, ghost = main && twoHanded(main); return <div key={slot + i} class={`peg ${slot}${i}`} title={row ? undefined : name} onDragOver={e => { if (linked) e.preventDefault(); }} onDrop={e => drop(e, own.id, "wear")}>{row ? cell(row, own.id, " fit") : <span class={ghost ? "ghosted" : ""}><Glyph name={ghost ? itemGlyph(main.name) : icon} /></span>}</div>; })}
          <img src={unit.image} alt="" /><strong class="ac serif" title="护甲等级">{unit.ac}</strong></div>
      </section>}
      {own && show("bag") && <section {...zone(own.id)}>
        <div class="line"><Choices label="类别" value={shelf} options={SHELVES} onChange={setShelf} /><input class="grow" type="search" placeholder="搜索" aria-label="搜索背包" value={text} onInput={e => setText(e.currentTarget.value)} />
          <button class="icon" title="按类别整理" aria-label="按类别整理" disabled={locked} onClick={tidy}><Glyph name="swap-bag" /></button><button class={`icon${adding ? " on" : ""}`} title="添加物品" aria-label="添加物品" aria-pressed={adding} disabled={locked} onClick={() => setAdding(!adding)}><Glyph name="feather" /></button></div>
        {adding && <ItemFinder disabled={locked} onPick={row => void run([{ action: "add", container: own.id, row }], `${who} 获得 ${row.name}${row.quantity > 1 ? ` ×${row.quantity}` : ""}`)} />}
        <div class="grid scroll">{mine.filter(matches).sort((a, b) => a.slot - b.slot).map(r => cell(r, own.id))}{shelf === "all" && !text && Array.from({ length: Math.max(0, 24 - mine.length) }, (_, i) => <span class="cell hollow" key={i} />)}</div>
        <div class="purse">{coins(own.id)}<div class={`burden${weight > max ? " over" : ""}`} title={`负重 ${Math.round(weight * 10) / 10}/${max} 磅${heavy ? `\n${heavy}` : ""}`}><i style={{ width: `${Math.min(100, max ? weight / max * 100 : 0)}%` }} /><u style={{ left: `${str * 5 / max * 100}%` }} /><u style={{ left: `${str * 10 / max * 100}%` }} /><span><Glyph name="weight" />{Math.round(weight * 10) / 10}/{max} 磅{heavy && ` · ${heavy}`}</span></div></div>
      </section>}
      {show("stash") && <section {...zone(publicId)}><h2 class="serif">公共仓库</h2><div class="grid scroll">{(boxes[publicId]?.items ?? []).filter(i => i.kind === "item").sort((a, b) => a.slot - b.slot).map(r => cell(r, publicId))}</div>{coins(publicId)}</section>}
    </div>
    <div class="detail">
      {focus ? <div class="about"><b class="serif">{focus.name}{focus.kind === "item" && focus.quantity > 1 ? ` ×${focus.quantity}` : ""}</b>{about?.line && <em>{about.line}</em>}{about?.text && <p class="scroll">{about.text}</p>}</div> : <span />}
      {picked && pick && <div class="acts">
        {usable && unit && pick.box === ownId && <button class="btn main" disabled={locked} onClick={() => send({ kind: "aim", unitId: unit.id, action: usable })}>使用</button>}
        {wearable && pick.box === ownId && <button class="btn main" disabled={locked} onClick={() => void equip(picked, !picked.equipped)}>{picked.equipped ? "卸下" : "装备"}</button>}
        {picked.kind === "item" && pick.box === ownId && (rawOf(picked).reqAttune || picked.attuned) && <button class="btn" disabled={locked || !picked.attuned && mine.filter(i => i.attuned).length >= 3} onClick={() => void run([{ action: "update", container: pick.box, id: picked.id, patch: { attuned: !picked.attuned } }], `${who} ${picked.attuned ? "解除同调" : "同调"} ${picked.name}`)}>{picked.attuned ? "解除同调" : "同调"}</button>}
        {picked.quantity > 1 && <Stepper label="数量" value={count} min={1} max={picked.quantity} onChange={setCount} />}
        {picked.quantity > 0 && <select aria-label="转移到" value="" disabled={locked} onChange={e => { const to = e.currentTarget.value; e.currentTarget.value = ""; if (to) transfer(pick.box, to, picked, Math.max(1, count)); }}><option value="">转移到…</option>{[...defs, ...friends].filter(d => d.id !== pick.box).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select>}
        {picked.kind === "item" && picked.quantity > 1 && count < picked.quantity && <button class="btn" disabled={locked} onClick={() => void run([{ action: "split", container: pick.box, id: picked.id, quantity: count, newId: crypto.randomUUID() }], `${who} 整理了背包`)}>拆分</button>}
        {picked.kind === "item" && <button class="btn" disabled={locked} onClick={() => void run([count < picked.quantity ? { action: "update", container: pick.box, id: picked.id, patch: { quantity: picked.quantity - count } } : { action: "remove", container: pick.box, ids: [picked.id] }], `${pick.box === publicId ? "公共仓库" : who} 丢弃 ${picked.name}${count > 1 ? ` ×${count}` : ""}`)}>丢弃</button>}
      </div>}
    </div>
  </div>;
}
const App = () => useReady() ? <Bag /> : null;
render(<App />, document.getElementById("root")!);
