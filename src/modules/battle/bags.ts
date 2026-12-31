import OBR from "@owlbear-rodeo/sdk";
import { cloudJson, cloudSession, roomPath, ROOM_KEY } from "../../cloud";
import { inventoryDocuments, inventoryProjection, type InventoryDefinition } from "../../workbench/inventory";
import type { Container, InventoryAuthority } from "../../workbench/inventory-model";
import { cardWrite } from "../characterCards/card-write";
import { flat, syncGear } from "./gear";
import type { Unit } from "./types";
import { cardRoom, loadCard } from "./unit";

export const BAG_CHANGED = "com.obr-suite/battle/bag-changed";
const CARD_UPDATED = "com.obr-suite/cc-card-updated";

export const publicBag = () => `public:${OBR.room.id}`;
export const ownBag = (unit: Unit | undefined): InventoryDefinition | null => unit?.cardId && unit.card ? { id: `card:${unit.cardId}`, name: unit.name, kind: "card", write: true, document: flat(unit.card) } : null;
export const bagsOf = (unit: Unit | undefined): InventoryDefinition[] => {
  const own = ownBag(unit);
  return [...(own ? [own] : []), { id: publicBag(), name: "公共仓库", kind: "public", write: true }];
};
export const bagsLinked = async () => !!cloudSession() && typeof (await OBR.room.getMetadata())[ROOM_KEY] === "string";
export const openBags = () => inventoryDocuments({
  send: async ({ sharedDocument: d }: any) => cloudJson(`${roomPath()}/documents/${d.key}`, d.operation === "read" ? {} : { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expected: d.expected, data: d.data }) }),
} as any, OBR.room.id);
export type Bags = ReturnType<typeof openBags>;

/** Edits a stored sheet and tells every client to reload it. */
export async function editCard(card: string, change: (doc: any) => any): Promise<void> {
  const old = structuredClone(await loadCard(card, true)), doc = change(old) ?? old;
  const response = await cardWrite(`/api/character/${encodeURIComponent(cardRoom())}/${encodeURIComponent(card)}/data`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(doc) });
  if (!response.ok) throw new Error(response.status === 401 ? "请先登录" : "角色卡没有保存");
  await OBR.broadcast.sendMessage(CARD_UPDATED, { cardId: card }, { destination: "ALL" });
}

/** Runs ledger operations in order, then writes every touched sheet once. */
export async function bagCommand(docs: Bags, defs: InventoryDefinition[], boxes: Record<string, Container>, gm: boolean, ...messages: any[]): Promise<Record<string, Container>> {
  const authority: InventoryAuthority = { gm, read: new Set(defs.map(d => d.id)), write: new Set(defs.filter(d => d.kind === "card" && d.write).map(d => d.id)), give: new Set(defs.map(d => d.id)) };
  let now = boxes, last: any = null;
  const changed = new Set<string>();
  try {
    for (const message of messages) {
      const { ledger, touched } = await docs.command({ operationId: crypto.randomUUID(), expected: Object.fromEntries(Object.values(now).map(b => [b.id, b.revision])), ...message }, authority) as { ledger: any; touched: string[] };
      last = ledger;
      for (const id of touched) changed.add(id);
      now = Object.fromEntries(Object.keys(now).map(id => [id, ledger.containers[id]]));
    }
  } finally {
    await Promise.all([...changed].filter(id => id.startsWith("card:")).map(id => editCard(id.slice(5), doc => {
      const next = inventoryProjection(doc, last.containers[id]);
      syncGear(next, boxes[id].items, last.containers[id].items);
      return next;
    })));
    if (changed.size) await OBR.broadcast.sendMessage(BAG_CHANGED, {}, { destination: "ALL" });
  }
  return now;
}

/** Reads the bags behind these definitions as they are now. */
export async function readBoxes(docs: Bags, defs: InventoryDefinition[], gm: boolean): Promise<Record<string, Container>> {
  docs.invalidate();
  return (await docs.view(defs, gm, publicBag())).containers as Record<string, Container>;
}

/** Takes one used item out of the unit's bag. */
export async function consume(docs: Bags, unit: Unit, gm: boolean, id: string, name: string): Promise<void> {
  const defs = bagsOf(unit);
  const boxes = await readBoxes(docs, defs, gm), box = boxes[defs[0].id], row = box?.items.find(i => i.id === id && i.name === name) ?? box?.items.find(i => i.name === name);
  if (box && row) await bagCommand(docs, defs, boxes, gm, row.quantity > 1 ? { action: "update", container: box.id, id: row.id, patch: { quantity: row.quantity - 1 } } : { action: "remove", container: box.id, ids: [row.id] });
}
