import OBR from "@owlbear-rodeo/sdk";
import { render } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { BC_ACCOUNT_CHANGED, cloudJson, cloudSession, roomPath, ROOM_KEY } from "../../cloud";
import { bindPanelDrag } from "../../utils/panelDrag";
import { PANEL_IDS } from "../../utils/panelLayout";
import { initial, inventoryDocuments, inventoryProjection, type InventoryDefinition } from "../../workbench/inventory";
import { stockWeight, type Container, type InventoryAuthority, type Stock } from "../../workbench/inventory-model";
import { openAccount } from "../account";
import { cardWrite } from "../characterCards/card-write";
import { itemAction } from "./actions";
import { Rich, Term } from "../glossary/term";
import { Icon, itemIcon } from "./icons";
import { send, useBarState, useReady, useUnit } from "./page";
import { cardRoom, loadCard } from "./unit";
import { BC_AIM } from "./types";

const CHANGED = "com.obr-suite/battle/bag-changed", CARD_UPDATED = "com.obr-suite/cc-card-updated";
const COINS: Record<string, [string, string]> = { pp: ["铂", "#dfe6ee"], gp: ["金", "#e2b647"], ep: ["琥珀金", "#c9c48e"], sp: ["银", "#b9bec6"], cp: ["铜", "#b8733f"] };

/** Sheets imported from a spreadsheet keep carried items in several lists. */
function flat(card: any): any {
  const inv = card?.inventory ?? {};
  if (card?.dnd_card_web || inv.items?.length) return card;
  const rows = [...inv.wondrous_items ?? [], ...inv.consumables ?? [], ...(inv.containers ?? []).flatMap((c: any) => c.items ?? [])].filter((r: any) => r?.name);
  return { ...card, inventory: { ...inv, items: rows.map((r: any) => ({ name: r.name, description: r.description ?? undefined, weight: Number(r.weight) || 0, quantity: Number.isSafeInteger(r.quantity) && r.quantity > 0 ? r.quantity : 1 })) } };
}

function Bag() {
  const state = useBarState(), shown = useUnit(state?.unitId ?? null), unit = shown?.unit;
  const [who, setWho] = useState<{ gm: boolean } | null>(null), [linked, setLinked] = useState(false), [boxes, setBoxes] = useState<Record<string, Container>>({}), [pick, setPick] = useState<{ box: string; id: string } | null>(null);
  const [count, setCount] = useState(1), [error, setError] = useState(""), [busy, setBusy] = useState(false), [over, setOver] = useState(""), head = useRef<HTMLElement>(null);
  const publicId = `public:${OBR.room.id}`, ownId = unit?.cardId ? `card:${unit.cardId}` : null;
  const docs = useMemo(() => inventoryDocuments({
    send: async ({ sharedDocument: d }: any) => cloudJson(`${roomPath()}/documents/${d.key}`, d.operation === "read" ? {} : { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expected: d.expected, data: d.data }) }),
  } as any, OBR.room.id), []);
  const defs: InventoryDefinition[] = [
    ...(ownId && unit?.card ? [{ id: ownId, name: unit.name, kind: "card" as const, write: true, document: flat(unit.card) }] : []),
    { id: publicId, name: "公共仓库", kind: "public", write: true },
  ];

  const refresh = async (force = false) => {
    if (!linked) return setBoxes(Object.fromEntries(defs.map(d => [d.id, initial(d)])));
    if (force) docs.invalidate();
    try { const view = await docs.view(defs, !!who?.gm, publicId); setBoxes(view.containers as Record<string, Container>); setError(""); }
    catch (e) { setError((e as Error).message); }
  };
  useEffect(() => bindPanelDrag(head.current!, PANEL_IDS.battleBag), []);
  useEffect(() => {
    const check = async () => setLinked(!!cloudSession() && typeof (await OBR.room.getMetadata())[ROOM_KEY] === "string");
    void OBR.player.getRole().then(r => setWho({ gm: r === "GM" }));
    void check();
    const offs = [OBR.broadcast.onMessage(BC_ACCOUNT_CHANGED, () => void check()), OBR.room.onMetadataChange(() => void check())];
    return () => offs.forEach(off => off());
  }, []);
  useEffect(() => { if (who) void refresh(); }, [who, linked, ownId, unit?.card]);
  useEffect(() => { setPick(null); }, [ownId]);

  const command = async (message: any) => {
    setBusy(true);
    const authority: InventoryAuthority = { gm: !!who?.gm, read: new Set(defs.map(d => d.id)), write: new Set(ownId ? [ownId] : []), give: new Set(defs.map(d => d.id)) };
    try {
      const { ledger, touched } = await docs.command({ operationId: crypto.randomUUID(), expected: Object.fromEntries(Object.values(boxes).map(b => [b.id, b.revision])), ...message }, authority) as { ledger: any; touched: string[] };
      for (const id of touched.filter(id => id.startsWith("card:"))) {
        const card = id.slice(5), doc = inventoryProjection(await loadCard(card, true), ledger.containers[id]);
        const response = await cardWrite(`/api/character/${encodeURIComponent(cardRoom())}/${encodeURIComponent(card)}/data`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(doc) });
        if (!response.ok) throw new Error("物品已移动，角色卡没有同步");
        await OBR.broadcast.sendMessage(CARD_UPDATED, { cardId: card }, { destination: "ALL" });
      }
      await OBR.broadcast.sendMessage(CHANGED, {}, { destination: "REMOTE" });
      await refresh(true);
      setPick(null);
    } catch (e) { await refresh(true); setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const latest = useRef({ refresh, command, boxes });
  latest.current = { refresh, command, boxes };
  useEffect(() => {
    const offs = [
      OBR.broadcast.onMessage(CHANGED, () => void latest.current.refresh(true)),
      OBR.broadcast.onMessage(BC_AIM, e => {
        const id = (e.data as any)?.used, box = Object.values(latest.current.boxes).find(b => b.items.some(i => i.id === id)), row = box?.items.find(i => i.id === id);
        if (box && row) void latest.current.command({ action: "update", container: box.id, id, patch: { quantity: row.quantity - 1 } });
      }),
    ];
    return () => offs.forEach(off => off());
  }, []);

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
            <Icon name={itemIcon(i.name)} /><span>{i.name}</span>{i.quantity > 1 && <b>{i.quantity}</b>}</button>)}</div>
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
