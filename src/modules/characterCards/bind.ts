import type { Item } from "@owlbear-rodeo/sdk";
import { isDegenerateResourceId, stableResourceId } from "../resourceTracker/id";
import { CARD_BINDING } from "./native-owner";

export const INIT_DEXMOD_META = "com.initiative-tracker/dexMod";
export const RESOURCES_BACKUP_KEY = "com.obr-suite/resources/backup-pre-idfix";
const RESOURCES_KEY = "com.obr-suite/resources/data";
const BUBBLES_META = "com.obr-suite/bubbles/data";
const EXTERNAL_BUBBLES_META = "com.owlbear-rodeo-bubbles-extension/metadata";

interface AutoResource { id?: string; name: string; type?: "count" | "bar" | "number"; current?: number; max: number; icon?: string }
export interface Repair { name: string; oldId: string; newId: string }

/** Older sheets can repeat or omit resource ids; the same list always gets the same ids. */
function sanitizeAutoResources(arr: AutoResource[]): AutoResource[] {
  const seen = new Set<string>();
  return arr.map((ar) => {
    if (!isDegenerateResourceId(ar.id) && !seen.has(ar.id!)) {
      seen.add(ar.id!);
      return ar;
    }
    return { ...ar, id: stableResourceId(ar.name, seen) };
  });
}

/** Binds a sheet to a token draft and copies hit points, armour class, initiative and resources onto it. */
export function bindCard(d: Item, cardId: string, card: any, keepHealth = false): Repair[] {
  const repairLog: Repair[] = [], stats = card?.core_stats ?? {}, hp = stats.hp ?? {};
  d.metadata[CARD_BINDING] = cardId;
  const init = stats.initiative == null ? NaN : Number(stats.initiative);
  if (Number.isFinite(init)) d.metadata[INIT_DEXMOD_META] = Math.round(init);
  if (card) {
    const seed: Record<string, unknown> = { "temporary health": 0, ...(d.metadata[BUBBLES_META] ?? d.metadata[EXTERNAL_BUBBLES_META]) as object | undefined };
    const health = hp.current ?? hp.max;
    if (typeof health === "number" && !(keepHealth && typeof seed.health === "number")) seed.health = health;
    if (typeof hp.max === "number") seed["max health"] = hp.max;
    if (typeof stats.ac === "number") seed["armor class"] = stats.ac;
    delete seed.hide;
    d.metadata[BUBBLES_META] = seed;
    if (d.metadata[EXTERNAL_BUBBLES_META] != null) d.metadata[EXTERNAL_BUBBLES_META] = seed;
  }
  const autoResources = Array.isArray(card?.auto_resources)
    ? sanitizeAutoResources(card.auto_resources.filter((r: any) => typeof r?.name === "string" && typeof r.max === "number")) : null;
  {
    const cur = Array.isArray(d.metadata[RESOURCES_KEY])
      ? (d.metadata[RESOURCES_KEY] as any[])
      : [];
    const usedIds = new Set<string>();
    for (const r of cur) {
      if (r && typeof r === "object" && !isDegenerateResourceId(r.id) && !usedIds.has(r.id)) {
        usedIds.add(r.id);
      }
    }
    const seenGood = new Set<string>();
    for (const r of cur) {
      if (!r || typeof r !== "object") continue;
      const bad = isDegenerateResourceId(r.id) || seenGood.has(r.id);
      if (!bad) {
        seenGood.add(r.id);
        continue;
      }
      if (repairLog.length === 0 && !(RESOURCES_BACKUP_KEY in d.metadata)) {
        d.metadata[RESOURCES_BACKUP_KEY] = {
          ts: Date.now(),
          resources: JSON.parse(JSON.stringify(cur)),
        };
      }
      const canonical = (autoResources ?? []).find(
        (ar) => ar.name === r.name && typeof ar.id === "string" && !usedIds.has(ar.id),
      );
      const oldId = typeof r.id === "string" ? r.id : "";
      let newId: string;
      if (canonical) {
        newId = canonical.id!;
        usedIds.add(newId);
      } else {
        newId = stableResourceId(String(r.name ?? ""), usedIds);
      }
      r.legacyId = oldId;
      r.id = newId;
      seenGood.add(newId);
      repairLog.push({ name: String(r.name ?? "?"), oldId, newId });
    }
  }
  if (autoResources && autoResources.length > 0) {
    const cur = Array.isArray(d.metadata[RESOURCES_KEY])
      ? (d.metadata[RESOURCES_KEY] as any[]).slice()
      : [];
    const usedIds = new Set<string>(
      cur.filter((r) => r && typeof r.id === "string").map((r) => r.id as string),
    );
    const byNameQueue = new Map<string, any[]>();
    for (const r of cur) {
      if (!r || typeof r !== "object") continue;
      const list = byNameQueue.get(r.name) ?? [];
      list.push(r);
      byNameQueue.set(r.name, list);
    }
    const consumed = new Map<string, number>();
    for (const ar of autoResources) {
      const queue = byNameQueue.get(ar.name) ?? [];
      const idx = consumed.get(ar.name) ?? 0;
      const existing = idx < queue.length ? queue[idx] : undefined;
      consumed.set(ar.name, idx + 1);
      if (existing) {
        existing.max = ar.max;
        if (typeof existing.current === "number" && existing.current > ar.max) {
          existing.current = ar.max;
        }
      } else {
        const id = typeof ar.id === "string" && !isDegenerateResourceId(ar.id) && !usedIds.has(ar.id)
          ? (usedIds.add(ar.id), ar.id)
          : stableResourceId(ar.name, usedIds);
        cur.push({
          id,
          name: ar.name,
          type: ar.type || "count",
          current: typeof ar.current === "number" ? ar.current : ar.max,
          max: ar.max,
          icon: ar.icon || "gem",
        });
      }
    }
    d.metadata[RESOURCES_KEY] = cur;
  }
  return repairLog;
}
