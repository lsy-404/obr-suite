import OBR from "@owlbear-rodeo/sdk";
import { render } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { BC_ACCOUNT_CHANGED, cloudSession } from "../../cloud";
import { bindPanelDrag } from "../../utils/panelDrag";
import { PANEL_IDS } from "../../utils/panelLayout";
import { initial } from "../../workbench/inventory";
import { stockWeight, type Container, type Stock } from "../../workbench/inventory-model";
import { openAccount } from "../account";
import { itemAction } from "./actions";
import { BAG_CHANGED, bagCommand, bagsLinked, bagsOf, openBags, ownBag, publicBag } from "./bags";
import { Rich, Term } from "../glossary/term";
import { itemGlyph } from "./glyph-map";
import { Glyph, Icon } from "./icons";
import { send, useBarState, useReady, useUnit } from "./page";
import "./bar.css";

const COINS: Record<string, [string, string]> = { pp: ["铂", "#dfe6ee"], gp: ["金", "#e2b647"], ep: ["琥珀金", "#c9c48e"], sp: ["银", "#b9bec6"], cp: ["铜", "#b8733f"] };

function Bag() {
  const state = useBarState(), shown = useUnit(state?.unitId ?? null), unit = shown?.unit;
  const [who, setWho] = useState<{ gm: boolean } | null>(null), [linked, setLinked] = useState(false), [boxes, setBoxes] = useState<Record<string, Container>>({}), [pick, setPick] = useState<{ box: string; id: string } | null>(null);
  const [count, setCount] = useState(1), [error, setError] = useState(""), [busy, setBusy] = useState(false), [over, setOver] = useState(""), head = useRef<HTMLElement>(null);
  const publicId = publicBag(), docs = useMemo(openBags, []), defs = bagsOf(unit), ownId = ownBag(unit)?.id ?? null;

  const refresh = async (force = false) => {
    if (!linked) return setBoxes(Object.fromEntries(defs.map(d => [d.id, initial(d)])));
    if (force) docs.invalidate();
    try { const view = await docs.view(defs, !!who?.gm, publicId); setBoxes(view.containers as Record<string, Container>); setError(""); }
    catch (e) { setError((e as Error).message); }
  };
  useEffect(() => bindPanelDrag(head.current!, PANEL_IDS.battleBag), []);
  useEffect(() => {
    const check = async () => setLinked(await bagsLinked());
    void OBR.player.getRole().then(r => setWho({ gm: r === "GM" }));
    void check();
    const offs = [OBR.broadcast.onMessage(BC_ACCOUNT_CHANGED, () => void check()), OBR.room.onMetadataChange(() => void check())];
    return () => offs.forEach(off => off());
  }, []);
  useEffect(() => { if (who) void refresh(); }, [who, linked, ownId, unit?.card]);
  useEffect(() => { setPick(null); }, [ownId]);

  const command = async (message: any) => {
    setBusy(true);
    try {
      await bagCommand(docs, defs, boxes, !!who?.gm, message);
      await refresh(true);
      setPick(null);
    } catch (e) { await refresh(true); setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => OBR.broadcast.onMessage(BAG_CHANGED, () => void latest.current(true)), []);

  const move = (from: string, to: string, row: Stock, quantity: number) => { if (from !== to) void command({ action: "transfer", from, to, rows: [{ id: row.id, quantity, newId: crypto.randomUUID() }] }); };
  const picked = pick && boxes[pick.box]?.items.find(i => i.id === pick.id), other = pick && defs.find(d => d.id !== pick.box), usable = picked && itemAction(picked);
  const desc = picked?.entry?.entries?.filter((v: unknown) => typeof v === "string").join(" ") ?? "";

  return <div class="panel col">
    <header class="head" ref={head}><h1 class="serif">背包</h1>
      {!linked && <button class="btn" onPointerDown={e => e.stopPropagation()} onClick={openAccount}>{cloudSession() ? "等待房主登录" : "登录后可移动物品"}</button>}
      <button class="icon" title="关闭" aria-label="关闭" onPointerDown={e => e.stopPropagation()} onClick={() => send({ kind: "panel", panel: "bag" })}><Icon name="close" /></button>
    </header>
    {error && <div class="error" role="alert">{error}</div>}
    <div class="bags" style={defs.length === 1 ? { gridTemplateColumns: "1fr" } : undefined}>
      {defs.map(d => {
        const box = boxes[d.id], items = (box?.items ?? []).filter(i => i.kind !== "resource").sort((a, b) => a.slot - b.slot), weight = box ? Math.round(stockWeight(box) * 10) / 10 : 0;
        return <section key={d.id} class={over === d.id ? "over" : ""} onDragOver={e => { if (linked) { e.preventDefault(); setOver(d.id); } }} onDragLeave={() => setOver("")}
          onDrop={e => { e.preventDefault(); setOver(""); try { const v = JSON.parse(e.dataTransfer!.getData("text/plain")), row = boxes[v.box]?.items.find(i => i.id === v.id); if (row) move(v.box, d.id, row, row.quantity); } catch {} }}>
          <h2 class="serif">{d.name}{weight > 0 && <small>{weight} 磅</small>}</h2>
          <div class="coins">{items.filter(i => i.kind === "currency" && i.quantity > 0).map(i => <button key={i.id} style={{ "--c": COINS[i.coin!]?.[1] } as any} onClick={() => { setPick({ box: d.id, id: i.id }); setCount(i.quantity); }}>{i.quantity} {COINS[i.coin!]?.[0]}</button>)}</div>
          <div class="grid scroll">{items.filter(i => i.kind !== "currency").map(i => <button key={i.id} draggable={linked} title={i.name} class={`cell${pick?.id === i.id && pick.box === d.id ? " on" : ""}${i.equipped ? " worn" : ""}`}
            onDragStart={e => e.dataTransfer!.setData("text/plain", JSON.stringify({ box: d.id, id: i.id }))} onClick={() => { setPick({ box: d.id, id: i.id }); setCount(1); }}>
            <Glyph name={itemGlyph(i.name)} color="#e6c88c" /><span>{i.name}</span>{i.quantity > 1 && <b>{i.quantity}</b>}</button>)}</div>
        </section>;
      })}
    </div>
    {picked && pick && <div class="detail">
      <p class="scroll"><Term name={picked.name}><b>{picked.name}</b></Term> <Rich text={desc} /></p>
      {usable && unit && pick.box === ownId && <button class="btn main" disabled={busy || !linked} onClick={() => send({ kind: "aim", unitId: unit.id, action: usable })}>使用</button>}
      {picked.kind === "item" && pick.box === ownId && <button class="btn" disabled={busy || !linked} onClick={() => void command({ action: "update", container: pick.box, id: picked.id, patch: { equipped: !picked.equipped } })}>{picked.equipped ? "卸下" : "装备"}</button>}
      {other && <>{picked.quantity > 1 && <input type="number" aria-label="数量" min={1} max={picked.quantity} value={count} onInput={e => setCount(Math.max(1, Math.min(picked.quantity, Math.trunc(Number(e.currentTarget.value)) || 1)))} />}
        <button class="btn" disabled={busy || !linked} onClick={() => move(pick.box, other.id, picked, count)}>{pick.box === ownId ? "放入仓库" : "拿走"}</button></>}
      {picked.kind === "item" && <button class="btn" disabled={busy || !linked} onClick={() => void command({ action: "remove", container: pick.box, ids: [picked.id] })}>丢弃</button>}
    </div>}
  </div>;
}
const App = () => useReady() ? <Bag /> : null;
render(<App />, document.getElementById("root")!);
