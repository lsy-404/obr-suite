import type { Stock } from "../../workbench/inventory-model";
import { damageType } from "./actions";
import type { Ability } from "./types";

export type Slot = "head" | "neck" | "cloak" | "armor" | "hands" | "feet" | "ring" | "melee" | "ranged";
export type Kind = Slot | "shield" | "consumable" | "tool" | "misc";
export type Shelf = "all" | "weapon" | "worn" | "consumable" | "misc";
type Row = Pick<Stock, "name" | "entry" | "type">;

const TYPES: Record<string, Kind> = { M: "melee", R: "ranged", LA: "armor", MA: "armor", HA: "armor", S: "shield", RG: "ring", P: "consumable", SC: "consumable", FD: "consumable", EXP: "consumable", A: "consumable", AF: "consumable", AT: "tool", T: "tool", GS: "tool", INS: "tool", RD: "melee", WD: "misc" };
const NAMES: [RegExp, Kind][] = [
  [/药水|药剂|卷轴|口粮|圣水|炼金|毒药|火油|燃油|铁蒺藜|滚珠|箭矢|弩矢|potion|scroll|ration|arrows|bolts/i, "consumable"], [/盾|shield/i, "shield"], [/头盔|兜帽|帽|冠|头环|helm|hat|circlet|crown/i, "head"], [/项链|护符|吊坠|颈|amulet|necklace|periapt/i, "neck"], [/披风|斗篷|cloak|cape/i, "cloak"],
  [/手套|护手|臂铠|护腕|gloves|gauntlet|bracers/i, "hands"], [/靴|鞋|boots|slippers/i, "feet"], [/戒指|指环|ring\b/i, "ring"], [/甲|长袍|法袍|armor|mail|robe/i, "armor"], [/弓|弩|投石索|飞镖|吹箭|bow|sling|dart/i, "ranged"], [/工具|套组|tools|kit\b/i, "tool"],
];
export const rawOf = (row: Row): any => row.entry?.raw ?? {};
const code = (raw: any) => String(raw.type ?? "").split("|")[0];

export function kindOf(row: Row): Kind {
  const raw = rawOf(row), named = NAMES.find(([re]) => re.test(row.name))?.[1];
  if (raw.weapon && typeof raw.weapon === "object") return /弹药|装填|ammunition|loading/i.test(raw.weapon.properties ?? "") || named === "ranged" ? "ranged" : "melee";
  if (raw.dmg1) return code(raw) === "R" ? "ranged" : "melee";
  return TYPES[code(raw)] ?? named ?? "misc";
}
export const slotOf = (kind: Kind): Slot | null => kind === "shield" ? "melee" : kind === "consumable" || kind === "tool" || kind === "misc" ? null : kind;
export const shelfOf = (kind: Kind): Exclude<Shelf, "all"> => kind === "melee" || kind === "ranged" ? "weapon" : kind === "consumable" ? "consumable" : slotOf(kind) ? "worn" : "misc";
export const ROOM: Record<Slot, number> = { head: 1, neck: 1, cloak: 1, armor: 1, hands: 1, feet: 1, ring: 2, melee: 2, ranged: 2 };

export function twoHanded(row: Row): boolean {
  const raw = rawOf(row), list: string[] = Array.isArray(raw.property) ? raw.property.map((p: any) => String(p?.uid ?? p).split("|")[0]) : [];
  return list.includes("2H") || /双手|two-handed/i.test(raw.weapon?.properties ?? "");
}
const load = (row: Row, slot: Slot) => slot === "ranged" || slot === "melee" ? twoHanded(row) ? 2 : 1 : 1;

/** Worn rows in the same slot that have to come off first, oldest first. */
export function displaced(rows: Stock[], row: Stock): Stock[] {
  const kind = kindOf(row), slot = slotOf(kind);
  if (!slot) return [];
  const worn = rows.filter(r => r.equipped && r.id !== row.id && slotOf(kindOf(r)) === slot), out: Stock[] = [];
  if (kind === "shield") out.push(...worn.filter(r => kindOf(r) === "shield"));
  const left = worn.filter(r => !out.includes(r));
  let used = left.reduce((n, r) => n + load(r, slot), 0) + load(row, slot);
  while (used > ROOM[slot] && left.length) { const off = left.shift()!; used -= load(off, slot); out.push(off); }
  return out;
}

const mod = (n: unknown) => Math.floor(((Number(n) || 10) - 10) / 2);
const armorOf = (rows: Stock[], dex: number): number | null => {
  const worn = rows.filter(r => r.equipped), body = worn.find(r => kindOf(r) === "armor" && Number(rawOf(r).ac)), odd = worn.some(r => kindOf(r) === "armor" && !Number(rawOf(r).ac) && /甲|mail|armor/i.test(r.name));
  if (odd) return null;
  const raw = body && rawOf(body), type = raw && code(raw), base = raw ? Number(raw.ac) + (type === "HA" ? 0 : type === "MA" ? Math.min(2, dex) : dex) : 10 + dex;
  return base + worn.filter(r => kindOf(r) === "shield").reduce((n, r) => n + (Number(rawOf(r).ac) || 2), 0);
};
/** Armor class gained or lost between two sets of worn gear; zero when a piece has no known value. */
function armorShift(before: Stock[], after: Stock[], doc: any): number {
  const dex = mod(doc.abilities?.dex?.total), a = armorOf(before, dex), b = armorOf(after, dex);
  return a === null || b === null ? 0 : b - a;
}

const PROPS: Record<string, string> = { "2H": "双手", A: "弹药", AF: "弹药", F: "灵巧", H: "重型", L: "轻型", LD: "装填", R: "触及", T: "投掷", V: "多用", S: "特殊" };
const DAMAGE: Record<string, string> = { S: "挥砍", P: "穿刺", B: "钝击", A: "强酸", C: "寒冷", F: "火焰", O: "力场", L: "闪电", N: "黯蚀", I: "毒素", Y: "心灵", R: "光耀", T: "雷鸣" };
/** Attack line for a weapon in this character's hands. */
export function attackLine(row: Row, card: any): any | null {
  const raw = rawOf(row), own = raw.weapon && typeof raw.weapon === "object" ? raw.weapon : null, dice = /\d*d\d+/i.exec(String(own?.damage ?? raw.dmg1 ?? ""))?.[0];
  if (!dice) return null;
  const codes: string[] = (Array.isArray(raw.property) ? raw.property : []).map((p: any) => String(p?.uid ?? p).split("|")[0]);
  const text = own ? String(own.properties ?? "") : codes.flatMap(c => PROPS[c] ? [c === "V" && raw.dmg2 ? `多用（${raw.dmg2}）` : c === "T" || c === "A" || c === "AF" ? `${PROPS[c]}${raw.range ? `（射程 ${raw.range}）` : ""}` : PROPS[c]] : []).join("，");
  const score = (a: Ability) => mod(card?.abilities?.[a]?.total), ranged = kindOf(row) === "ranged", ability = /灵巧|finesse/i.test(text) ? Math.max(score("str"), score("dex")) : ranged ? score("dex") : score("str");
  const plus = Number(String(raw.bonusWeapon ?? "").replace("+", "")) || 0, proficiency = Number(card?.core_stats?.proficiency_bonus) || 2, signed = (n: number) => n ? `${n > 0 ? "+" : ""}${n}` : "";
  const mastery = own?.mastery ?? (Array.isArray(raw.mastery) ? raw.mastery.map((m: any) => String(m?.uid ?? m).split("|")[0]).join("、") : null);
  return {
    name: row.name, proficient: true, attack_bonus: `+${ability + proficiency + plus}`.replace("+-", "-"), damage: `${dice}${signed(ability + plus)}`, damage_type: own?.damage_type ?? damageType(DAMAGE[raw.dmgType] ?? raw.dmgType),
    extra_damage: own?.extra_damage ?? null, extra_damage_type: own?.extra_damage_type ?? null, mastery: mastery || null, mastery_effect: own?.mastery_effect ?? null, weight: raw.weight ?? null, ammo_type: null, properties: text,
  };
}

/** Sheets imported from a spreadsheet keep weapons, armor and packs in separate lists; read them all as carried items. */
export function flat(card: any): any {
  const inv = card?.inventory ?? {};
  if (!card || card.dnd_card_web || inv.items?.length) return card;
  const rows: any[] = [
    ...(card.combat?.weapons ?? []).filter((w: any) => w?.name).map((w: any) => ({ name: w.name, weight: w.weight, equipped: true, description: [w.properties, w.damage && `${w.damage} ${w.damage_type ?? ""}`].filter(Boolean).join("\n"), raw: { weapon: w } })),
    ...[card.combat?.armor].filter((a: any) => a?.name).map((a: any) => ({ name: a.name, weight: a.weight, equipped: !!a.equipped, raw: { type: a.dex_bonus_cap === 0 ? "HA" : a.dex_bonus_cap === 2 ? "MA" : "LA", ac: a.ac_base } })),
    ...[card.combat?.shield].filter((s: any) => s?.equipped || s?.name).map((s: any) => ({ name: s.name || "盾牌", weight: s.weight ?? 6, equipped: !!s.equipped, raw: { type: "S", ac: s.ac_bonus } })),
    ...[...inv.wondrous_items ?? [], ...inv.consumables ?? [], ...(inv.containers ?? []).flatMap((c: any) => c.items ?? [])].filter((r: any) => r?.name),
  ];
  const selections = rows.map((r, i) => ({
    id: `imported-item:${i}`, quantity: Number.isSafeInteger(r.quantity) && r.quantity > 0 ? r.quantity : 1, equipped: !!r.equipped, attuned: !!r.attuned,
    entry: { id: `imported:item:${r.name}`, kind: "item", name: r.name, english: r.name, source: "IMPORTED", edition: "both", packId: "imported", revision: "0.3", entries: r.description ? [r.description] : [], raw: { ...r.raw, weight: Number(r.weight) || 0 } },
  }));
  return { ...card, dnd_card_web: { selections } };
}

/** Brings the attack list and armor class in line with what is carried and worn now. */
export function syncGear(doc: any, before: Stock[], after: Stock[]): void {
  const had = new Set(before.map(r => r.name)), has = new Set(after.map(r => r.name)), list: any[] = doc.combat?.weapons ?? [];
  const kept = list.filter(w => !(had.has(w?.name) && !has.has(w.name))), names = new Set(kept.map(w => w?.name));
  const gained = after.flatMap(r => { if (names.has(r.name) || r.kind !== "item") return []; const line = attackLine(r, doc); if (line) names.add(r.name); return line ? [line] : []; });
  if (kept.length !== list.length || gained.length) doc.combat = { ...doc.combat, weapons: [...kept, ...gained] };
  const shift = armorShift(before, after, doc);
  if (shift && Number.isFinite(doc.core_stats?.ac)) doc.core_stats = { ...doc.core_stats, ac: doc.core_stats.ac + shift };
}

export interface Load { weight: number; max: number; str: number }
export function carried(card: any): Load {
  const doc = flat(card), coins = doc?.dnd_card_web?.inventory?.coins ?? doc?.inventory?.coins ?? doc?.inventory?.currency?.wallet ?? {};
  const rows: any[] = (doc?.dnd_card_web?.selections ?? []).filter((s: any) => s.entry?.kind === "item"), str = Number(card?.abilities?.str?.total) || 10;
  const items = rows.length ? rows.reduce((n, s) => n + (Number(s.entry.raw?.weight) || 0) * (s.quantity ?? 1), 0) : (doc?.inventory?.items ?? []).reduce((n: number, i: any) => n + (Number(i.weight) || 0) * (i.quantity ?? 1), 0);
  return { weight: items + Object.values(coins).reduce((n: number, v) => n + (Number(v) || 0), 0) * 0.02, max: Number(card?.inventory?.encumbrance?.max_capacity) || str * 15, str };
}
