import { damageType } from "./actions";
import { DICE } from "./roll";
import type { Action, Damage, Hazard, Unit } from "./types";

const PRESETS_KEY = "com.obr-suite/battle/presets";
export const builtinPresets: Hazard[] = [
  { name: "坠落 10 尺", damage: [{ dice: "1d6", type: "钝击" }] },
  { name: "落穴", damage: [{ dice: "2d6", type: "钝击" }], save: { ability: "dex", dc: 15, half: false }, statuses: ["倒地"] },
  { name: "毒镖", damage: [{ dice: "1d4", type: "穿刺" }, { dice: "2d6", type: "毒素" }], toHit: 8 },
  { name: "火焰喷口", damage: [{ dice: "4d6", type: "火焰" }], save: { ability: "dex", dc: 14, half: true } },
  { name: "毒气", damage: [{ dice: "3d6", type: "毒素" }], save: { ability: "con", dc: 13, half: true }, statuses: ["中毒"] },
  { name: "蛛网", damage: [], save: { ability: "dex", dc: 12, half: false }, statuses: ["束缚"] },
  { name: "岩浆", damage: [{ dice: "10d10", type: "火焰" }] },
];

export function ownPresets(): Hazard[] {
  try { const rows = JSON.parse(localStorage.getItem(PRESETS_KEY) ?? "[]"); return Array.isArray(rows) ? rows : []; } catch { return []; }
}
export const savePresets = (rows: Hazard[]) => localStorage.setItem(PRESETS_KEY, JSON.stringify(rows));

/** Reads "2d10+3 穿刺 + 1d6 火焰"; null when something is left over. */
export function parseDamage(text: string): Damage[] | null {
  const out: Damage[] = [];
  const rest = text.replace(/((?:\d*d\d+|\d+)(?:\s*[+-]\s*(?:\d*d\d+|\d+))*)\s*([^\d\s+\-,，、]+)?/gi, (_, dice: string, type?: string) => { out.push({ dice: dice.replace(/\s/g, ""), type: type ? damageType(type) : "" }); return ""; });
  return /[^\s+,，、]/.test(rest) || out.some(d => !DICE.test(d.dice)) ? null : out;
}
export const damageText = (damage: Damage[]) => damage.map(d => `${d.dice} ${d.type}`.trim()).join(" + ");

export const hazardAction = (h: Hazard): Action => ({
  id: "hazard", name: h.name, group: "common", cost: "free", kind: h.toHit !== undefined && !h.save ? "attack" : "save",
  toHit: h.toHit, reach: 5, damage: h.damage, save: h.save, statuses: h.statuses,
});

/** Stands in for the attacker when nobody is acting. */
export function hazardUnit(name: string, near: Unit, item = near.item, center = near.center): Unit {
  const ten = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, zero = { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 };
  return {
    id: HAZARD, name, item: { ...item, visible: true }, image: "", side: near.side === "party" ? "foe" : "party", hp: null, maxHp: 0, tempHp: 0, ac: 10, speed: 0, size: 1, center,
    abilities: ten, saves: zero, resist: [], immune: [], vulnerable: [], statuses: [], actions: [], attacks: 1, turn: { moved: 0 }, dc: 10, perception: 0, secret: false, skills: {}, load: null,
  };
}
export const HAZARD = "hazard";
