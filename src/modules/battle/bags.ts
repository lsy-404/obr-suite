import OBR from "@owlbear-rodeo/sdk";
import { cloudJson, cloudSession, roomPath, ROOM_KEY } from "../../cloud";
import { inventoryDocuments, inventoryProjection, type InventoryDefinition } from "../../workbench/inventory";
import type { Container, InventoryAuthority } from "../../workbench/inventory-model";
import { cardWrite } from "../characterCards/card-write";
import type { Unit } from "./types";
import { cardRoom, loadCard } from "./unit";

export const BAG_CHANGED = "com.obr-suite/battle/bag-changed";
const CARD_UPDATED = "com.obr-suite/cc-card-updated";

/** Sheets imported from a spreadsheet keep carried items in several lists. */
function flat(card: any): any {
  const inv = card?.inventory ?? {};
  if (card?.dnd_card_web || inv.items?.length) return card;
  const rows = [...inv.wondrous_items ?? [], ...inv.consumables ?? [], ...(inv.containers ?? []).flatMap((c: any) => c.items ?? [])].filter((r: any) => r?.name);
  return { ...card, inventory: { ...inv, items: rows.map((r: any) => ({ name: r.name, description: r.description ?? undefined, weight: Number(r.weight) || 0, quantity: Number.isSafeInteger(r.quantity) && r.quantity > 0 ? r.quantity : 1 })) } };
}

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

export async function bagCommand(docs: Bags, defs: InventoryDefinition[], boxes: Record<string, Container>, gm: boolean, message: any): Promise<void> {
  const authority: InventoryAuthority = { gm, read: new Set(defs.map(d => d.id)), write: new Set(defs.filter(d => d.kind === "card").map(d => d.id)), give: new Set(defs.map(d => d.id)) };
  const { ledger, touched } = await docs.command({ operationId: crypto.randomUUID(), expected: Object.fromEntries(Object.values(boxes).map(b => [b.id, b.revision])), ...message }, authority) as { ledger: any; touched: string[] };
  for (const id of touched.filter(id => id.startsWith("card:"))) {
    const card = id.slice(5), doc = inventoryProjection(await loadCard(card, true), ledger.containers[id]);
    const response = await cardWrite(`/api/character/${encodeURIComponent(cardRoom())}/${encodeURIComponent(card)}/data`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(doc) });
    if (!response.ok) throw new Error("物品已移动，角色卡没有同步");
    await OBR.broadcast.sendMessage(CARD_UPDATED, { cardId: card }, { destination: "ALL" });
  }
  await OBR.broadcast.sendMessage(BAG_CHANGED, {}, { destination: "ALL" });
}

/** Takes one used item out of the unit's bag. */
export async function consume(docs: Bags, unit: Unit, gm: boolean, id: string, name: string): Promise<void> {
  const defs = bagsOf(unit);
  docs.invalidate();
  const boxes = (await docs.view(defs, gm, publicBag())).containers as Record<string, Container>, box = boxes[defs[0].id], row = box?.items.find(i => i.id === id && i.name === name) ?? box?.items.find(i => i.name === name);
  if (box && row) await bagCommand(docs, defs, boxes, gm, row.quantity > 1 ? { action: "update", container: box.id, id: row.id, patch: { quantity: row.quantity - 1 } } : { action: "remove", container: box.id, ids: [row.id] });
}
