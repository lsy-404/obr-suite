import OBR from "@owlbear-rodeo/sdk";
import { cloudJson } from "../../cloud";
import { isUnit } from "../battle/unit";
import { bindCard } from "./bind";
import { CARD_LIST, type DirectoryCard } from "./directory";
import { CARD_BINDING } from "./native-owner";

/** Writes a sheet as a new card or over `replace`, then brings `token` and every token already bound to it up to date. */
export async function saveCard(card: any, to: { replace?: string; token?: string; owner?: string } = {}): Promise<DirectoryCard> {
  const room = encodeURIComponent(OBR.room.id);
  const send = (path: string, method: string, body: unknown) => cloudJson<DirectoryCard>(`/api/character/${path}`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const entry = to.replace
    ? await send(`${room}/${encodeURIComponent(to.replace)}/data`, "PUT", card)
    : await send(`create-from-json?room=${room}&uploader=${encodeURIComponent(await OBR.player.getName())}`, "POST", { data: card });
  const [meta, role, me, items] = await Promise.all([OBR.scene.getMetadata(), OBR.player.getRole(), OBR.player.getId(), OBR.scene.items.getItems(isUnit)]);
  const rows = (Array.isArray(meta[CARD_LIST]) ? meta[CARD_LIST] : []) as DirectoryCard[], old = rows.find(c => c.id === entry.id);
  await OBR.scene.setMetadata({ [CARD_LIST]: old ? rows.map(c => c === old ? { ...c, ...entry } : c) : [entry, ...rows] });
  const targets = items.filter(i => (role === "GM" || i.createdUserId === me) && (i.id === to.token || i.metadata[CARD_BINDING] === entry.id)).map(i => i.id);
  if (targets.length) await OBR.scene.items.updateItems(targets, rows => {
    for (const d of rows) {
      bindCard(d, entry.id, card, d.metadata[CARD_BINDING] === entry.id);
      if (role === "GM" && to.owner && d.id === to.token) d.createdUserId = to.owner;
    }
  });
  for (const destination of ["LOCAL", "REMOTE"] as const) void OBR.broadcast.sendMessage("com.obr-suite/cc-card-updated", { cardId: entry.id, roomId: OBR.room.id, url: entry.url }, { destination });
  return entry;
}
