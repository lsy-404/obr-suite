import OBR from "@owlbear-rodeo/sdk";
import { render } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { BC_ACCOUNT_CHANGED, cloudSession, roomLinked } from "../../cloud";
import { startSceneSync } from "../../state";
import { bindPanelDrag } from "../../utils/panelDrag";
import { PANEL_IDS } from "../../utils/panelLayout";
import type { Stock } from "../../workbench/inventory-model";
import { openAccount } from "../account";
import { textColorFor } from "../statusTracker/types";
import { bagCommand, openBags, ownBag, readBoxes } from "./bags";
import { Glyph } from "./icons";
import { send, useReady, useUnits } from "./page";
import { Choices, Head, ItemFinder, Stepper } from "./parts";
import { readPlugins, rulesOf } from "./rules";
import type { Op, Status, Unit } from "./types";
import { catalog, readWorld } from "./unit";
import "./bar.css";

const COINS = [["cp", "铜币"], ["sp", "银币"], ["ep", "琥珀金币"], ["gp", "金币"], ["pp", "铂金币"]] as const;
type Coin = typeof COINS[number][0];
function Master() {
  useEffect(startSceneSync, []);
  const units = useUnits(), head = useRef<HTMLElement>(null), docs = useMemo(openBags, []);
  const [picked, setPicked] = useState<string[]>([]), [states, setStates] = useState<Status[]>([]), [rounds, setRounds] = useState(0), [find, setFind] = useState(""), [hp, setHp] = useState(5), [coin, setCoin] = useState<Coin>("gp"), [sum, setSum] = useState(10), [linked, setLinked] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  useEffect(() => bindPanelDrag(head.current!, PANEL_IDS.battleMaster), []);
  useEffect(() => {
    const read = () => void readWorld().then(w => { const rules = rulesOf(readPlugins(w.metadata)); setStates([...new Map([...catalog(w, rules).values()].map(s => [s.name, s])).values()]); });
    const check = () => void roomLinked().then(setLinked);
    read(); check();
    void OBR.player.getSelection().then(s => setPicked(s ?? []));
    const offs = [OBR.player.onChange(p => setPicked(p.selection ?? [])), OBR.scene.onMetadataChange(read), OBR.broadcast.onMessage(BC_ACCOUNT_CHANGED, check), OBR.room.onMetadataChange(check)];
    return () => offs.forEach(off => off());
  }, []);
  const roster = units.filter(u => u.side === "party" || picked.includes(u.id)), list = units.filter(u => picked.includes(u.id)), names = list.map(u => u.name).join("、"), carriers = [...new Map(list.filter(u => u.cardId && u.card).map(u => [u.cardId, u])).values()];
  const toggle = (id: string) => void OBR.player.select(picked.includes(id) ? picked.filter(p => p !== id) : [...picked, id], true);
  const grant = (as: "status" | "hp", ops: Op[], text: string) => send({ kind: "grant", as, ops, text });
  const mark = (s: Status) => { const all = list.every(u => u.statuses.some(x => x.name === s.name)); grant("status", list.map(u => ({ kind: "status", id: u.id, ...(all ? { remove: [s.id] } : { add: [s.id], ...(rounds && { rounds }) }) })), `${names} ${all ? "移除" : "获得"} ${s.name}${!all && rounds ? `（${rounds} 轮）` : ""}`); };

  const give = async (make: (unit: Unit, items: Stock[], box: string) => any | null, text: string) => {
    setBusy(true);
    const failed: string[] = [];
    // 背包共用一份账本，逐个写入
    for (const unit of carriers) try {
      const def = ownBag(unit)!, boxes = await readBoxes(docs, [def], true), message = make(unit, boxes[def.id].items, def.id);
      await bagCommand(docs, [def], boxes, true, message);
      send({ kind: "note", as: "item", text: `${unit.name} ${text}` });
    } catch (e) { failed.push(`${unit.name}：${(e as Error).message}`); }
    setError(failed.join("；"));
    setBusy(false);
  };
  const pay = (sign: 1 | -1) => void give((_, items, container) => {
    const row = items.find(i => i.coin === coin);
    if (!row || row.quantity + sign * sum < 0) throw new Error("钱不够");
    return { action: "update", container, id: row.id, patch: { quantity: row.quantity + sign * sum } };
  }, `${sign > 0 ? "获得" : "失去"} ${sum} ${COINS.find(c => c[0] === coin)![1]}`);
  const none = !list.length, noBag = busy || !linked || !carriers.length;
  return <div class="panel col">
    <Head title="主持人" panel="master" handle={head}>{!linked && <button class="btn" onClick={openAccount}>{cloudSession() ? "等待房主登录" : "登录后可给予物品"}</button>}</Head>
    <div class="faces">{roster.map(u => <button key={u.id} class={picked.includes(u.id) ? "on" : ""} aria-pressed={picked.includes(u.id)} title={u.name} aria-label={u.name} onClick={() => toggle(u.id)}><img src={u.image} alt="" /></button>)}<button class="btn" onClick={() => void OBR.player.select(units.filter(u => u.side === "party").map(u => u.id), true)}>全队</button></div>
    {error && <div class="error" role="alert">{error}</div>}
    <div class="ledger scroll">
      <section><h2 class="serif"><Glyph name="healing" />生命</h2><div class="line"><Stepper label="点数" value={hp} min={1} onChange={setHp} /><button class="btn" disabled={none} onClick={() => grant("hp", list.map(u => ({ kind: "damage", id: u.id, amount: hp })), `${names} 受到 ${hp} 点伤害`)}>伤害</button><button class="btn" disabled={none} onClick={() => grant("hp", list.map(u => ({ kind: "heal", id: u.id, amount: hp })), `${names} 恢复 ${hp} 点生命`)}>治疗</button><button class="btn" disabled={none} onClick={() => grant("hp", list.map(u => ({ kind: "temp", id: u.id, amount: hp })), `${names} 获得 ${hp} 点临时生命`)}>临时生命</button></div></section>
      <section><h2 class="serif"><Glyph name="cursed-star" />状态</h2><div class="line"><input class="grow" type="search" placeholder="搜索状态" aria-label="搜索状态" value={find} onInput={e => setFind(e.currentTarget.value)} /><span>持续轮数</span><Stepper label="持续轮数" value={rounds} max={99} onChange={setRounds} /></div>
        <div class="marks">{states.filter(s => s.name.includes(find.trim())).map(s => { const on = list.length > 0 && list.every(u => u.statuses.some(x => x.name === s.name)); return <button key={s.id} disabled={none} aria-pressed={on} class={on ? "on" : ""} style={{ "--c": s.color, "--t": textColorFor(s.color) } as any} onClick={() => mark(s)}>{s.name}</button>; })}</div></section>
      <section><h2 class="serif"><Glyph name="two-coins" />金钱</h2><div class="line"><Stepper label="金额" value={sum} min={1} onChange={setSum} /><Choices label="币种" value={coin} options={COINS.map(([k, n]) => [k, n.replace(/币$/, "")] as const)} onChange={setCoin} /></div><div class="line"><button class="btn" disabled={noBag} onClick={() => pay(1)}>给予</button><button class="btn" disabled={noBag} onClick={() => pay(-1)}>扣除</button></div></section>
      <section><h2 class="serif"><Glyph name="chest" />物品</h2><ItemFinder disabled={noBag} onPick={row => void give((_, __, container) => ({ action: "add", container, row: { ...row, id: crypto.randomUUID() } }), `获得 ${row.name}${row.quantity > 1 ? ` ×${row.quantity}` : ""}`)} /></section>
    </div>
  </div>;
}
const App = () => useReady() ? <Master /> : null;
render(<App />, document.getElementById("root")!);
