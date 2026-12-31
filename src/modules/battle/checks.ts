import { ABILITIES, ABILITY_NAMES, type Ability, type Unit } from "./types";

export interface Check { id: string; name: string; ability: Ability; kind: "ability" | "save" | "skill" }
const rows: [string, string, Ability, string][] = [
  ["athletics", "运动", "str", "biceps"], ["acrobatics", "特技", "dex", "contortionist"], ["sleight of hand", "巧手", "dex", "robber-hand"], ["stealth", "隐匿", "dex", "hood"],
  ["investigation", "调查", "int", "magnifying-glass"], ["arcana", "奥秘", "int", "book-aura"], ["history", "历史", "int", "secret-book"], ["nature", "自然", "int", "oak-leaf"], ["religion", "宗教", "int", "holy-symbol"],
  ["perception", "察觉", "wis", "awareness"], ["insight", "洞悉", "wis", "brain"], ["animal handling", "驯兽", "wis", "horse-head"], ["medicine", "医药", "wis", "medicines"], ["survival", "求生", "wis", "campfire"],
  ["persuasion", "游说", "cha", "conversation"], ["deception", "欺瞒", "cha", "duality-mask"], ["intimidation", "威吓", "cha", "screaming"], ["performance", "表演", "cha", "lyre"],
];
export const SKILL_GLYPH: Record<string, string> = Object.fromEntries(rows.map(r => [r[0], r[3]]));
export const SKILLS: Check[] = rows.map(([id, name, ability]) => ({ id, name, ability, kind: "skill" }));
export const abilityCheck = (a: Ability): Check => ({ id: a, name: ABILITY_NAMES[a], ability: a, kind: "ability" });
export const saveCheck = (a: Ability): Check => ({ id: `save:${a}`, name: `${ABILITY_NAMES[a]}豁免`, ability: a, kind: "save" });
export const CHECKS: Check[] = [...SKILLS, ...ABILITIES.map(abilityCheck), ...ABILITIES.map(saveCheck)];

const mod = (n: number) => Math.floor((n - 10) / 2);
/** Skill totals from a sheet or a monster block, falling back to the ability. */
export function skillsOf(card: any, raw: any, abilities: Record<Ability, number>): Record<string, number> {
  const alias: Record<string, string[]> = { "animal handling": ["驯养", "动物驯养"], insight: ["洞察"], performance: ["演艺"], persuasion: ["说服"], deception: ["欺骗"], intimidation: ["威胁"], medicine: ["医疗"], survival: ["生存"], perception: ["感知"], stealth: ["隐蔽", "潜行"], "sleight of hand": ["妙手"], acrobatics: ["杂技"] };
  return Object.fromEntries(SKILLS.map(s => {
    const own = (card?.skills ?? []).find((v: any) => v?.name === s.name || alias[s.id]?.includes(v?.name)), listed = raw?.skill?.[s.id];
    const value = own ? Number(own.total) : listed !== undefined ? Number(String(listed).replace(/\s/g, "")) : NaN;
    return [s.id, Number.isFinite(value) ? value : mod(abilities[s.ability])];
  }));
}
export const bonusOf = (unit: Unit, c: Check): number => c.kind === "save" ? unit.saves[c.ability] : c.kind === "skill" ? unit.skills[c.id] : mod(unit.abilities[c.ability]);
