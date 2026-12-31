import { stripTagsToText } from "../dice/tags";
import { ABILITIES, ABILITY_NAMES, type Ability, type Action, type Area, type Cost, type Damage } from "./types";
import { DICE } from "./roll";
import { readBook } from "./spellbook";

const TYPES = ["钝击", "穿刺", "挥砍", "火焰", "寒冷", "冷冻", "闪电", "强酸", "酸", "毒素", "雷鸣", "心灵", "光耀", "黯蚀", "死灵", "力场"];
const ENGLISH: Record<string, string> = { bludgeoning: "钝击", piercing: "穿刺", slashing: "挥砍", fire: "火焰", cold: "寒冷", lightning: "闪电", acid: "强酸", poison: "毒素", thunder: "雷鸣", psychic: "心灵", radiant: "光耀", necrotic: "黯蚀", force: "力场" };
const ALIAS: Record<string, string> = { 冷冻: "寒冷", 酸: "强酸", 死灵: "黯蚀" };
const TYPE = `${TYPES.join("|")}|${Object.keys(ENGLISH).join("|")}`;
const ABILITY_ENGLISH: Record<Ability, string> = { str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma" };

export function damageType(value: unknown): string {
  const raw = String(value ?? "").trim(), hit = new RegExp(TYPE, "i").exec(raw)?.[0] ?? raw;
  return ENGLISH[hit.toLowerCase()] ?? ALIAS[hit] ?? hit;
}

const list = (v: unknown): any[] => Array.isArray(v) ? v : [];
const number = (v: unknown): number | undefined => { const n = Number(String(v ?? "").match(/[+-]?\s*\d+/)?.[0]?.replace(/\s/g, "")); return Number.isFinite(n) && v != null && v !== "" ? n : undefined; };
const bonus = (v: unknown): number | undefined => number(String(v ?? "").replace(/^\s*1?d20/i, ""));
const cleanDice = (v: unknown): string => String(v ?? "").replace(/\s+/g, "").replace(/[−–]/g, "-");

export function cost(text: unknown): Cost {
  const v = String(text ?? "");
  return /附赠|bonus/i.test(v) ? "bonus" : /反应|reaction/i.test(v) ? "reaction" : /动作|action/i.test(v) || !v ? "action" : "free";
}

function area(text: string): Area | undefined {
  let m: RegExpExecArray | null;
  if ((m = /(\d+)\s*尺长?的?\s*锥|(\d+)-foot[- ]cone/i.exec(text))) return { shape: "cone", size: Number(m[1] ?? m[2]) };
  if ((m = /(\d+)\s*尺长[、，,\s]*(\d+)\s*尺宽|(\d+)-foot-long,?\s*(\d+)-foot-wide/i.exec(text))) return { shape: "line", size: Number(m[1] ?? m[3]), width: Number(m[2] ?? m[4]) };
  if ((m = /(\d+)\s*尺长?的?\s*(?:线[状形]|直线)|(\d+)-foot[- ]line/i.exec(text))) return { shape: "line", size: Number(m[1] ?? m[2]), width: 5 };
  m = /半径(?:为)?\s*(\d+)\s*尺[^。，]{0,6}?(?:球|柱|光环)|(\d+)\s*尺半径[^。，]{0,8}?(?:球|柱|光环|范围|区域)|(\d+)-foot-radius/i.exec(text);
  return m ? { shape: "sphere", size: Number(m[1] ?? m[2] ?? m[3]) } : undefined;
}

function saveIn(text: string): Ability | undefined {
  return ABILITIES.find(a => new RegExp(`${ABILITY_NAMES[a]}豁免|${ABILITY_ENGLISH[a]} saving`, "i").test(text));
}

function damageIn(text: string): Damage[] {
  const out: Damage[] = [];
  let end = 0;
  for (const m of text.matchAll(new RegExp(`(\\d+d\\d+(?:\\s*[+-]\\s*\\d+)?)\\s*[)）]?\\s*点?\\s*的?\\s*(${TYPE})?\\s*(?:伤害|damage)`, "gi"))) {
    if (out.length && /或|若|如果|。|升环|强化|\b(?:or|if)\b|\.\s/i.test(text.slice(end, m.index))) break;
    out.push({ dice: cleanDice(m[1]), type: damageType(m[2] ?? "") });
    end = m.index + m[0].length;
  }
  return out;
}

const WEAPON = { group: "weapon", cost: "action", kind: "attack" } as const;

function weapons(card: any): Action[] {
  const items = list(card?.inventory?.items);
  return list(card?.combat?.weapons).flatMap((w, i): Action[] => {
    const held = items.filter(r => r?.name === w?.name);
    if (!w?.name || held.length && !held.some(r => r.equipped) || !DICE.test(cleanDice(w.damage))) return [];
    const text = String(w.properties ?? ""), range = /(\d+)\s*\/\s*(\d+)/.exec(text), thrown = /投掷|thrown/i.test(text);
    const extra = cleanDice(w.extra_damage), ranged = !!range && !thrown;
    return [{
      ...WEAPON, id: `weapon:${i}`, name: String(w.name), toHit: bonus(w.attack_bonus) ?? 0,
      ...(!ranged && { reach: /触及|reach/i.test(text) ? 10 : 5 }),
      ...(range && { range: Number(range[1]), longRange: Number(range[2]) }),
      damage: [{ dice: cleanDice(w.damage), type: damageType(w.damage_type) }, ...(DICE.test(extra) ? [{ dice: extra, type: damageType(w.extra_damage_type) }] : [])],
      desc: [text, w.mastery && `精通：${w.mastery}。${w.mastery_effect ?? ""}`].filter(Boolean).join("\n"),
    }];
  });
}

const upcast = (desc: string): string | undefined =>
  /(?:法术位每比[^。]{0,14}高[一1]环|for each spell slot level above)[^。.]{0,40}?(\d+d\d+)/i.exec(desc)?.[1];

function spells(card: any): Action[] {
  const s = card?.spellcasting, seen = new Set<string>(), level = Number(card?.total_level) || 1;
  return readBook(card).filter(v => v.ready).flatMap((spell, i): Action[] => {
    const name = String(spell?.name ?? "").trim();
    if (!name || seen.has(name)) return [];
    seen.add(name);
    const desc = spell.desc, meta = spell.meta ?? {}, rank = Number(spell.level) || 0;
    const reachText = String(meta.range ?? ""), touch = /触碰|触及|touch/i.test(reachText), self = /自身|self/i.test(reachText);
    const base: Action = {
      id: `spell:${i}`, name, group: "spell", cost: cost(meta.casting_time), kind: "note", desc, level: rank, ...(meta.school && { school: String(meta.school) }), ...(meta.english && { english: String(meta.english) }),
      ...(rank && upcast(desc) && { upcast: upcast(desc) }), ...(meta.concentration && { concentration: true }), ...(touch && { reach: 5 }), ...(!touch && !self && { range: number(reachText) }),
    };
    const attack = /(近战|远程)(?:法术)?攻击|(melee|ranged) spell attack/i.exec(desc), save = saveIn(desc), shape = area(`${reachText} ${desc}`);
    let damage = damageIn(desc);
    if (!rank && damage.length) {
      const scaled = [...desc.matchAll(/(\d+)\s*级[（(]\s*(\d+d\d+)/g)].filter(m => Number(m[1]) <= level).pop();
      if (scaled) damage = [{ ...damage[0], dice: scaled[2] }, ...damage.slice(1)];
    }
    if (attack && damage.length && !self) return [{ ...base, kind: "attack", toHit: bonus(s?.attack_bonus) ?? 0, damage, ...(/近战|melee/i.test(attack[0]) && { reach: 5, range: undefined }) }];
    if (save && (damage.length || shape)) return [{ ...base, kind: "save", save: { ability: save, dc: Number(s?.save_dc) || 10, half: /一半|减半|half/i.test(desc) }, damage, ...(shape && { area: shape }) }];
    const heal = /(?:恢复|回复|regains?)[^。.]{0,24}?(\d+d\d+(?:\s*[+-]\s*\d+)?)/i.exec(desc);
    if (heal) {
      const mod = /施法(?:关键)?属性调整值|spellcasting ability modifier/i.test(desc) ? (Number(s?.save_dc) || 10) - 8 - (Number(card?.core_stats?.proficiency_bonus) || 2) : 0;
      return [{ ...base, kind: "heal", heal: `${cleanDice(heal[1])}${mod ? `${mod > 0 ? "+" : ""}${mod}` : ""}` }];
    }
    return [base];
  });
}

const featureCost = (text: string): Cost => /附赠动作|bonus action/i.test(text) ? "bonus" : /(?:以|用|使用|作为)(?:一个|一次|你的)?反应|use your reaction/i.test(text) ? "reaction" : /(?:以|用|使用|作为|执行)(?:一个|一次|你的)?(?:魔法)?动作|as an action/i.test(text) ? "action" : "free";
function features(card: any): Action[] {
  const f = card?.features ?? {};
  return [...list(f.class_features), ...list(f.race_features), ...list(f.feats), ...list(f.fighting_style_feats), ...list(f.special_abilities)]
    .flatMap((row, i): Action[] => row?.name ? [{ id: `feature:${i}`, name: String(row.name), group: "feature", cost: featureCost(String(row.description ?? row.desc ?? "")), kind: "note", desc: String(row.description ?? row.desc ?? "") }] : []);
}

export const cardActions = (card: any): Action[] => [...weapons(card), ...spells(card), ...features(card)];

export const flatten = (entry: any): string => typeof entry === "string" ? entry : Array.isArray(entry) ? entry.map(flatten).join("\n") : entry && typeof entry === "object" ? [entry.name, flatten(entry.entries ?? entry.items ?? entry.entry ?? "")].filter(Boolean).join("。") : "";

function monsterAction(entry: any, at: Cost, id: string, group: Action["group"]): Action | null {
  const rawName = String(entry?.name ?? ""), body = flatten(entry?.entries), text = stripTagsToText(body);
  const name = stripTagsToText(rawName.replace(/\{@recharge[^}]*\}/g, "")).replace(/[（(][^（()）]*[）)]\s*$/, "").trim();
  if (!name) return null;
  const base: Action = { id, name, group, cost: at, kind: "note", desc: `${stripTagsToText(rawName)}\n${text}` };
  const kind = /\{@atkr? ([^}]+)\}/.exec(body)?.[1], hit = /\{@hit ([+-]?\d+)/.exec(body);
  const plain = body.replace(/\{@(?:damage|dice) ([^}|]+)[^}]*\}/g, "$1");
  if (kind && hit) {
    const hitAt = plain.search(/\{@h\}|命中[：:]|Hit:/), range = /(?:射程|range)\s*[：:]?\s*(\d+)(?:\s*\/\s*(\d+))?/i.exec(text), kinds = kind.split(",").map(k => k.trim()[0]);
    return {
      ...base, kind: "attack", group: group === "common" ? "weapon" : group, toHit: Number(hit[1]), damage: damageIn(plain.slice(Math.max(0, hitAt))),
      ...(kinds.includes("m") && { reach: Number(/(?:触及|reach)\s*(\d+)/i.exec(text)?.[1] ?? 5) }),
      ...(kinds.includes("r") && range && { range: Number(range[1]), longRange: range[2] ? Number(range[2]) : undefined }),
    };
  }
  const dc = /\{@dc (\d+)/.exec(body), ability = (/\{@actSave (str|dex|con|int|wis|cha)\}/.exec(body)?.[1] as Ability | undefined) ?? saveIn(text);
  if (dc && ability) return {
    ...base, kind: "save", save: { ability, dc: Number(dc[1]), half: /减半|一半|half/i.test(text) }, damage: damageIn(plain),
    ...(area(text) && { area: area(text) }), ...(/(\d+)\s*尺内|within (\d+) feet/i.test(text) && { range: number(/(\d+)\s*尺内|within (\d+) feet/i.exec(text)![0].match(/\d+/)![0]) }),
  };
  return base;
}

export function monsterActions(raw: any): Action[] {
  const rows: [any[], Cost, string, Action["group"]][] = [
    [list(raw?.action), "action", "action", "weapon"], [list(raw?.bonus), "bonus", "bonus", "feature"],
    [list(raw?.reaction), "reaction", "reaction", "feature"], [list(raw?.legendary), "free", "legendary", "feature"], [list(raw?.trait), "free", "trait", "feature"],
  ];
  const spells = new Set([...JSON.stringify(raw?.spellcasting ?? []).matchAll(/\{@spell ([^}|]+)/g)].map(m => m[1].trim()));
  return [
    ...rows.flatMap(([entries, at, key, group]) => entries.flatMap((e, i) => monsterAction(e, at, `monster:${key}:${i}`, group) ?? [])),
    ...[...spells].map((name): Action => ({ id: `monster:spell:${name}`, name, group: "spell", cost: "action", kind: "note" })),
  ];
}
export const monsterSpellDc = (raw: any): number => Number(/\{@dc (\d+)/.exec(JSON.stringify(raw?.spellcasting ?? ""))?.[1]) || 0;

const defenses = (v: unknown, key: string): string[] => list(v).flatMap(x => typeof x === "string" ? [damageType(x)] : x && typeof x === "object" && !x.note && !x.cond ? defenses(x[key], key) : []);
export const monsterDefenses = (raw: any) => ({ resist: defenses(raw?.resist, "resist"), immune: defenses(raw?.immune, "immune"), vulnerable: defenses(raw?.vulnerable, "vulnerable") });
export const cardDefenses = (card: any) => {
  const words = (v: unknown) => list(v).map(x => damageType(typeof x === "string" ? x : x?.name));
  return { resist: words(card?.defenses?.resistances), immune: words(card?.defenses?.immunities), vulnerable: [] as string[] };
};

export const commonActions: Action[] = [
  { id: "core.dash", name: "疾走", group: "common", cost: "action", kind: "flag", flag: "dash", desc: "本回合移动力翻倍。" },
  { id: "core.dodge", name: "回避", group: "common", cost: "action", kind: "flag", flag: "dodge", desc: "到下个回合开始前，对你的攻击具有劣势，敏捷豁免具有优势。" },
  { id: "core.disengage", name: "撤离", group: "common", cost: "action", kind: "flag", flag: "disengage", desc: "本回合移动不触发借机攻击。" },
  { id: "core.hide", name: "躲藏", group: "common", cost: "action", kind: "flag", flag: "hide", desc: "进行一次敏捷（隐匿）检定。" },
];

const COUNTS: Record<string, number> = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, two: 2, three: 3, four: 4, five: 5 };
export function attacksPerAction(card: any, raw: any): number {
  if (card) {
    const level = Math.max(0, ...list(card.classes).filter(c => /战士|fighter/i.test(c?.name ?? "")).map(c => Number(c.level) || 0));
    return list(card.features?.class_features).some(f => /额外攻击|extra attack/i.test(f?.name ?? "")) ? level >= 20 ? 4 : level >= 11 ? 3 : 2 : 1;
  }
  const multi = list(raw?.action).find(a => /多重攻击|multiattack/i.test(a?.name ?? ""));
  return multi ? COUNTS[/([一两二三四五])次|\b(two|three|four|five)\b/i.exec(flatten(multi.entries))?.slice(1).find(Boolean)?.toLowerCase() ?? ""] ?? 2 : 1;
}

/** Potions and other carried items that are used up. */
export function itemAction(row: { id: string; name: string; entry?: any }): Action | null {
  const desc = stripTagsToText(flatten(row.entry?.entries)), heal = /(?:恢复|回复|regains?)[^。.]{0,24}?(\d+d\d+(?:\s*[+-]\s*\d+)?)/i.exec(desc)?.[1]
    ?? (/治疗药水|potion of healing/i.test(row.name) ? "2d4+2" : undefined);
  const base = { id: `item:${row.id}`, name: row.name, group: "item", desc, stock: row.id } as const;
  if (heal) return { ...base, cost: "bonus", kind: "heal", reach: 5, heal: cleanDice(heal) };
  return /药|卷轴|油|圣水|毒|强酸|炼金|铁蒺藜|滚珠|炸弹|火把|口粮|香|potion|scroll|oil|vial|flask|torch|caltrops|ball bearings|rations/i.test(row.name) ? { ...base, cost: "action", kind: "note" } : null;
}
