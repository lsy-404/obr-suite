import { stripTagsToText } from "../dice/tags";
import { flatten } from "./actions";
import type { Found } from "./library";

export interface BookSpell { key: string; name: string; level: number; ready: boolean; desc: string; meta: any; fixed?: boolean }
const list = (v: unknown): any[] => Array.isArray(v) ? v : [];
const SCHOOLS: Record<string, string> = { A: "防护", C: "咒法", D: "预言", E: "惑控", V: "塑能", I: "幻术", N: "死灵", T: "变化" };
const UNITS: Record<string, string> = { action: "动作", bonus: "附赠动作", reaction: "反应", minute: "分钟", hour: "小时" };

/** Sheet-style details of a content library spell. */
export function metaOf(raw: any): any {
  const time = raw?.time?.[0], range = raw?.range, at = range?.distance, shape: Record<string, string> = { cone: "锥形", line: "直线", radius: "半径", sphere: "球形", cube: "立方", hemisphere: "半球", emanation: "光环" };
  const reach = at?.type === "touch" ? "触碰" : at?.type === "self" ? "自身" : at?.amount ? `${range.type === "point" ? "" : "自身，"}${at.type === "miles" ? at.amount * 5280 : at.amount} 尺${shape[range.type] ?? ""}` : "";
  return { school: SCHOOLS[raw?.school] ?? raw?.school, casting_time: time ? `${time.number ?? 1} ${UNITS[time.unit] ?? time.unit}` : "", range: reach, concentration: !!raw?.duration?.some((d: any) => d.concentration), ritual: !!raw?.meta?.ritual, english: raw?.ENG_name };
}
export const describe = (raw: any) => stripTagsToText(flatten([...list(raw?.entries), ...list(raw?.entriesHigherLevel)]));

export function readBook(card: any): BookSpell[] {
  const s = card?.spellcasting ?? {}, web = card?.dnd_card_web, raws = new Map<string, any>(list(web?.selections).filter(r => r.entry?.kind === "spell").map(r => [r.id, r.entry.raw]));
  const known = web && web.spellSettings?.mode !== "prepared", seen = new Set<string>();
  const row = (v: any, ready: boolean): BookSpell[] => {
    const key = String(v?.selectionId ?? v?.name ?? ""), raw = raws.get(v?.selectionId);
    if (!key || seen.has(key)) return [];
    seen.add(key);
    return [{ key, name: v.name, level: Number(v.level) || 0, ready, desc: v.description ?? "", meta: raw ? metaOf(raw) : v.meta ?? {} }];
  };
  return [...list(s.cantrips_known).flatMap(v => row(v, true)), ...list(s.prepared).flatMap(v => row(v, true)), ...list(s.always_known).flatMap(v => row(v, !web || known || !!web.spellSettings?.special?.[v?.selectionId])), ...list(s.spellbook).flatMap(v => row(v, false))].sort((a, b) => a.level - b.level || a.name.localeCompare(b.name, "zh"));
}
export const capacity = (card: any): number | null => Number(card?.spellcasting?.max_prepared) || Number(card?.dnd_card_web?.spellSettings?.capacity) || null;

type Lists = Record<"cantrips_known" | "prepared" | "always_known" | "spellbook", any[]>;
const LISTS = ["cantrips_known", "prepared", "always_known", "spellbook"] as const;
const listsOf = (doc: any): Lists => Object.fromEntries(LISTS.map(k => [k, list(doc.spellcasting?.[k])])) as Lists;
const same = (v: any, key: string) => v?.selectionId === key || v?.name === key;

/** Prepares a spell or puts it back on the shelf. */
export function setReady(doc: any, key: string, ready: boolean): void {
  const all = listsOf(doc), spell = LISTS.flatMap(k => all[k]).find(v => same(v, key));
  if (!spell) return;
  const web = doc.dnd_card_web?.spellSettings;
  if (web && web.mode !== "prepared") {
    // 随等级选择的角色改为逐个预备，先保留已有的全部法术
    all.prepared = [...all.prepared, ...all.always_known.filter(v => Number(v.level))]; all.always_known = all.always_known.filter(v => !Number(v.level));
    Object.assign(web, { mode: "prepared", modeOverride: true, prepared: all.prepared.map(v => v.selectionId).filter(Boolean) });
  }
  const shelf = doc.dnd_card_web ? "always_known" : "spellbook", to = ready ? Number(spell.level) ? "prepared" : "cantrips_known" : shelf;
  for (const k of LISTS) all[k] = all[k].filter(v => !same(v, key));
  all[to].push(spell);
  doc.spellcasting = { ...doc.spellcasting, ...all };
  if (web && spell.selectionId) {
    web.prepared = [...list(web.prepared).filter((id: string) => id !== spell.selectionId), ...(ready && spell.level ? [spell.selectionId] : [])];
  }
}
export function learn(doc: any, found: Found): void {
  const all = listsOf(doc), level = Number(found.raw.level) || 0;
  if (LISTS.some(k => all[k].some(v => v?.name === found.name))) return;
  const spell: any = { level, name: found.name, description: describe(found.raw), meta: { ...metaOf(found.raw), source: found.source } };
  if (doc.dnd_card_web) {
    spell.selectionId = crypto.randomUUID();
    doc.dnd_card_web.selections.push({ id: spell.selectionId, quantity: 1, level: 1, equipped: true, entry: { id: `${found.source}:spell:${found.english}`, kind: "spell", name: found.name, english: found.english, source: found.source, edition: /^X/.test(found.source) ? "2024" : "2014", packId: "catalog", revision: "1", entries: found.raw.entries ?? [], raw: found.raw } });
  }
  all[level ? doc.dnd_card_web ? "always_known" : "spellbook" : "cantrips_known"].push(spell);
  doc.spellcasting = { ...doc.spellcasting, ...all };
}
export function forget(doc: any, key: string): void {
  const all = listsOf(doc), web = doc.dnd_card_web, id = LISTS.flatMap(k => all[k]).find(v => same(v, key))?.selectionId;
  for (const k of LISTS) all[k] = all[k].filter(v => !same(v, key));
  doc.spellcasting = { ...doc.spellcasting, ...all };
  if (!web || !id) return;
  web.selections = web.selections.filter((r: any) => r.id !== id);
  const s = web.spellSettings, drop = (v?: Record<string, string[]>) => v && Object.fromEntries(Object.entries(v).map(([k, ids]) => [k, ids.filter(x => x !== id)]));
  if (s) Object.assign(s, { prepared: list(s.prepared).filter((x: string) => x !== id), ...(s.cantrips && { cantrips: drop(s.cantrips) }), ...(s.classSpells && { classSpells: drop(s.classSpells) }) });
}
