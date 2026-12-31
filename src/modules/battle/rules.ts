import OBR from "@owlbear-rodeo/sdk";
import { check, evaluate, test, type Scope } from "./expr";
import { ABILITIES, RULES_KEY, type Ability, type Action, type Cost, type Unit } from "./types";
import { DICE } from "./roll";

export type HookEvent = "attack.before" | "attack.hit" | "damage.before" | "save.before" | "check.before" | "move.before" | "turn.start" | "turn.end";
export type EffectOp = "advantage" | "disadvantage" | "bonus" | "ac" | "crit" | "fail" | "block" | "damage" | "multiply" | "speed" | "addStatus" | "removeStatus" | "heal" | "log" | "attack" | "succeed";
export interface Effect {
  op: EffectOp; value?: string; type?: string; to?: "attacker" | "target" | "self"; reason?: string; rounds?: number;
  /** The receiver saves against `dc` first; success cancels the effect, or halves it with `half`. */
  save?: Ability; dc?: string; half?: boolean;
}
export type Trigger = "move.leave" | "spell.cast" | "attack.hit" | "attack.miss" | "save.failed" | "damage.before" | "damage.after" | "turn.start" | "turn.end";
/** Something a creature may do when an event happens; asked unless `auto`. */
export interface Reaction {
  id: string; name: string; on: Trigger; when?: string;
  /** Names of actions or features the creature must have. */
  requires?: string[];
  cost?: Cost; slot?: number; auto?: boolean; do: Effect[];
}
export interface Hook { on: HookEvent; when?: string; do: Effect[] }
export interface RulePlugin {
  id: string;
  name: string;
  version: string;
  desc?: string;
  settings?: { diagonal?: "5" | "5-10-5"; opportunityAttacks?: boolean };
  statuses?: { id: string; name: string; color?: string; rounds?: number }[];
  actions?: (Omit<Action, "group"> & { group?: Action["group"] })[];
  hooks?: Hook[];
  reactions?: Reaction[];
}
export interface InstalledPlugin { enabled: boolean; plugin: RulePlugin }

const attack = (when: string, op: "advantage" | "disadvantage", reason: string): Hook => ({ on: "attack.before", when, do: [{ op, reason }] });
const any = (who: string, ...names: string[]) => `(${names.map(n => `has(${who},'${n}')`).join(" || ")})`;
const helpless = (who: string) => any(who, "眩晕", "震慑", "麻痹", "昏迷", "石化");

export const corePlugin: RulePlugin = {
  id: "dnd5e-core", name: "5E 核心规则", version: "1.0.0",
  settings: { diagonal: "5", opportunityAttacks: true },
  hooks: [
    attack("has(target,'倒地') && distance <= 5", "advantage", "目标倒地"),
    attack("has(target,'倒地') && distance > 5", "disadvantage", "目标倒地且较远"),
    attack(any("attacker", "倒地", "中毒", "束缚", "目盲", "恐慌", "劣势"), "disadvantage", "自身状态"),
    attack(any("attacker", "隐形", "优势", "受助"), "advantage", "自身状态"),
    attack(any("target", "束缚", "目盲"), "advantage", "目标状态"),
    attack("has(target,'隐形')", "disadvantage", "目标隐形"),
    attack(helpless("target"), "advantage", "目标无法防备"),
    attack("target.dodge", "disadvantage", "目标回避"),
    attack("ranged && longRange", "disadvantage", "超出常规射程"),
    attack("ranged && threatened", "disadvantage", "敌人近身"),
    { on: "attack.before", when: "cover == 'half'", do: [{ op: "ac", value: "2", reason: "半身掩护" }] },
    { on: "attack.before", when: "cover == 'three'", do: [{ op: "ac", value: "5", reason: "四分之三掩护" }] },
    { on: "attack.before", when: `distance <= 5 && ${any("target", "麻痹", "昏迷")}`, do: [{ op: "crit", reason: "近身命中即重击" }] },
    { on: "attack.before", when: "has(attacker,'祝福')", do: [{ op: "bonus", value: "1d4", reason: "祝福" }] },
    { on: "save.before", when: "has(target,'祝福')", do: [{ op: "bonus", value: "1d4", reason: "祝福" }] },
    { on: "save.before", when: `(ability == 'str' || ability == 'dex') && ${helpless("target")}`, do: [{ op: "fail", reason: "无法防备" }] },
    { on: "save.before", when: "ability == 'dex' && has(target,'束缚')", do: [{ op: "disadvantage", reason: "束缚" }] },
    { on: "save.before", when: "ability == 'dex' && target.dodge", do: [{ op: "advantage", reason: "回避" }] },
    { on: "save.before", when: "ability == 'dex' && cover == 'half'", do: [{ op: "bonus", value: "2", reason: "半身掩护" }] },
    { on: "save.before", when: "ability == 'dex' && cover == 'three'", do: [{ op: "bonus", value: "5", reason: "四分之三掩护" }] },
    { on: "check.before", when: any("self", "中毒", "恐慌", "劣势"), do: [{ op: "disadvantage", reason: "自身状态" }] },
    { on: "check.before", when: any("self", "优势", "受助"), do: [{ op: "advantage", reason: "自身状态" }] },
    { on: "check.before", when: "has(self,'神导术')", do: [{ op: "bonus", value: "1d4", reason: "神导术" }] },
    { on: "damage.before", when: "has(target,'石化')", do: [{ op: "multiply", value: "0.5", reason: "石化" }] },
    { on: "move.before", when: any("self", "束缚", "受擒", "麻痹", "眩晕", "震慑", "昏迷", "石化"), do: [{ op: "speed", value: "0", reason: "无法移动" }] },
    { on: "attack.before", when: "has(target,'护盾术')", do: [{ op: "ac", value: "5", reason: "护盾术" }] },
  ],
  statuses: [{ id: "shield-spell", name: "护盾术", color: "#5b8fd6" }],
  reactions: [
    { id: "opportunity", name: "借机攻击", on: "move.leave", do: [{ op: "attack" }] },
    { id: "shield", name: "护盾术", on: "attack.hit", when: "isTarget && !crit && total < ac + 5", requires: ["护盾术", "Shield"], slot: 1, do: [{ op: "ac", value: "5" }, { op: "addStatus", value: "护盾术", to: "self", rounds: 1 }] },
    { id: "riposte", name: "还击", on: "attack.miss", when: "isTarget && !ranged", requires: ["还击", "Riposte"], do: [{ op: "attack" }] },
    { id: "counterspell", name: "法术反制", on: "spell.cast", when: "isFoe && distance <= 60", requires: ["法术反制", "反制法术", "Counterspell"], slot: 3, do: [{ op: "block", save: "con", dc: "self.dc" }] },
    { id: "uncanny-dodge", name: "直觉闪避", on: "damage.before", when: "isTarget && byAttack", requires: ["直觉闪避", "Uncanny Dodge"], do: [{ op: "multiply", value: "0.5" }] },
    { id: "absorb-elements", name: "吸收元素", on: "damage.before", when: "isTarget && (has(damage,'强酸') || has(damage,'寒冷') || has(damage,'火焰') || has(damage,'闪电') || has(damage,'雷鸣'))", requires: ["吸收元素", "Absorb Elements"], slot: 1, do: [{ op: "multiply", value: "0.5" }] },
    { id: "interception", name: "拦截", on: "damage.before", when: "isAlly && !isTarget && byAttack && near <= 5", requires: ["拦截", "Interception"], do: [{ op: "bonus", value: "-1d10-2" }] },
    { id: "hellish-rebuke", name: "炼狱叱喝", on: "damage.after", when: "isTarget && isFoe && distance <= 60", requires: ["炼狱叱喝", "地狱叱喝", "地狱斥责", "Hellish Rebuke"], slot: 1, do: [{ op: "damage", value: "2d10", type: "火焰", save: "dex", dc: "self.dc", half: true }] },
    { id: "legendary-resistance", name: "传奇抗性", on: "save.failed", when: "isTarget", requires: ["传奇抗性", "Legendary Resistance"], cost: "free", do: [{ op: "succeed" }] },
    { id: "concentration", name: "专注检定", on: "damage.after", when: "isTarget && has(self,'专注')", cost: "free", auto: true, do: [{ op: "removeStatus", value: "专注", to: "self", save: "con", dc: "max(10, min(30, floor(amount / 2)))" }] },
  ],
};

export const samplePlugins: RulePlugin[] = [
  { id: "flanking", name: "夹击", version: "1.0.0", desc: "与盟友在目标两侧近战时，攻击具有优势。", hooks: [{ on: "attack.before", when: "!ranged && flanked", do: [{ op: "advantage", reason: "夹击" }] }] },
  { id: "diagonal-5-10-5", name: "斜向 5-10-5", version: "1.0.0", desc: "斜向移动交替消耗 5 尺与 10 尺，测距同步改变。", settings: { diagonal: "5-10-5" } },
  { id: "brutal-crit", name: "残忍重击", version: "1.0.0", desc: "重击额外造成 1d8 心灵伤害。", hooks: [{ on: "attack.hit", when: "crit", do: [{ op: "damage", value: "1d8", type: "心灵", reason: "残忍重击" }] }] },
  { id: "bg3-shove", name: "附赠动作推撞", version: "1.0.0", desc: "所有单位可用附赠动作推倒 5 尺内的目标。", statuses: [{ id: "prone", name: "倒地", color: "#8b6f47" }], actions: [{ id: "bg3.shove", name: "推撞", cost: "bonus", kind: "save", reach: 5, save: { ability: "str", dc: 13, half: false }, statuses: ["prone"], desc: "目标进行 DC 13 力量豁免，失败则倒地。" }] },
  { id: "thorns", name: "荆棘护甲", version: "1.0.0", desc: "带有「荆棘」状态的单位被近战命中后，询问是否让攻击者受到 1d6 穿刺伤害。", statuses: [{ id: "thorns", name: "荆棘", color: "#5d8a3c" }], reactions: [{ id: "thorns", name: "荆棘", on: "damage.after", when: "isTarget && isFoe && byAttack && distance <= 5 && has(self,'荆棘')", cost: "free", do: [{ op: "damage", value: "1d6", type: "穿刺" }] }] },
];

const EVENTS: HookEvent[] = ["attack.before", "attack.hit", "damage.before", "save.before", "check.before", "move.before", "turn.start", "turn.end"];
const OPS: EffectOp[] = ["advantage", "disadvantage", "bonus", "ac", "crit", "fail", "block", "damage", "multiply", "speed", "addStatus", "removeStatus", "heal", "log", "attack", "succeed"];
const TRIGGERS: Trigger[] = ["move.leave", "spell.cast", "attack.hit", "attack.miss", "save.failed", "damage.before", "damage.after", "turn.start", "turn.end"];
const COSTS: Cost[] = ["action", "bonus", "reaction", "free"];
const NEEDS_VALUE = new Set<EffectOp>(["bonus", "ac", "damage", "multiply", "speed", "addStatus", "removeStatus", "heal", "log"]);

function fail(path: string, message: string): never { throw new Error(`${path}：${message}`); }
function text(value: unknown, path: string, max: number, required = false): void {
  if (value === undefined && !required) return;
  if (typeof value !== "string" || value.length > max || (required && !value.trim())) fail(path, `需要不超过 ${max} 字的文字`);
}
function list(value: unknown, path: string, max: number): any[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) fail(path, `需要不超过 ${max} 项的数组`);
  return value;
}
function known(value: object, path: string, keys: string[]): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(path, "需要对象");
  for (const key of Object.keys(value)) if (!keys.includes(key)) fail(path, `不认识的字段 ${key}`);
}
function amount(value: unknown, path: string, min: number, max: number): void {
  if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max)) fail(path, `需要 ${min} 到 ${max} 的数字`);
}
function dice(value: unknown, path: string): void {
  if (typeof value !== "string" || value.length > 60 || !DICE.test(value.replace(/\s/g, ""))) fail(path, "骰子写法无效");
}
function expression(value: string, path: string): void {
  try { check(value); } catch (e) { fail(path, (e as Error).message); }
}

function effectList(value: unknown, path: string): void {
  const effects = list(value, path, 8);
  if (!effects.length) fail(path, "至少一项");
  effects.forEach((e, j) => {
    const at = `${path}[${j}]`;
    known(e, at, ["op", "value", "type", "to", "reason", "rounds", "save", "dc", "half"]);
    if (!OPS.includes(e.op)) fail(`${at}.op`, `只能是 ${OPS.join("、")}`);
    text(e.value, `${at}.value`, 200, NEEDS_VALUE.has(e.op)); text(e.type, `${at}.type`, 12); text(e.reason, `${at}.reason`, 80); amount(e.rounds, `${at}.rounds`, 1, 1000);
    if (e.to !== undefined && !["attacker", "target", "self"].includes(e.to)) fail(`${at}.to`, "只能是 attacker、target、self");
    if (["bonus", "damage", "heal"].includes(e.op)) dice(e.value, `${at}.value`);
    if (["ac", "multiply", "speed"].includes(e.op)) expression(e.value!, `${at}.value`);
    if (e.save !== undefined) {
      if (!ABILITIES.includes(e.save)) fail(`${at}.save`, "属性无效");
      text(e.dc, `${at}.dc`, 200, true); expression(e.dc!, `${at}.dc`);
    }
    if (e.half !== undefined && typeof e.half !== "boolean") fail(`${at}.half`, "只能是 true 或 false");
  });
}

export function parsePlugin(value: unknown): RulePlugin {
  const p = value as RulePlugin;
  known(p, "插件", ["id", "name", "version", "desc", "settings", "statuses", "actions", "hooks", "reactions"]);
  if (typeof p.id !== "string" || !/^[\w.-]{1,60}$/.test(p.id) || p.id === corePlugin.id) fail("id", "只能用英文、数字和 . _ -，且不能与核心规则相同");
  text(p.name, "name", 40, true); text(p.version, "version", 20, true); text(p.desc, "desc", 400);
  if (p.settings) {
    known(p.settings, "settings", ["diagonal", "opportunityAttacks"]);
    if (p.settings.diagonal !== undefined && !["5", "5-10-5"].includes(p.settings.diagonal)) fail("settings.diagonal", "只能是 5 或 5-10-5");
    if (p.settings.opportunityAttacks !== undefined && typeof p.settings.opportunityAttacks !== "boolean") fail("settings.opportunityAttacks", "只能是 true 或 false");
  }
  list(p.statuses, "statuses", 40).forEach((s, i) => {
    const path = `statuses[${i}]`;
    known(s, path, ["id", "name", "color", "rounds"]);
    text(s.id, `${path}.id`, 60, true); text(s.name, `${path}.name`, 20, true); amount(s.rounds, `${path}.rounds`, 1, 1000);
    if (s.color !== undefined && !/^#[0-9a-f]{6}$/i.test(s.color)) fail(`${path}.color`, "需要 #rrggbb");
  });
  list(p.actions, "actions", 40).forEach((a, i) => {
    const path = `actions[${i}]`;
    known(a, path, ["id", "name", "group", "cost", "kind", "toHit", "reach", "range", "longRange", "damage", "heal", "save", "area", "statuses", "desc"]);
    text(a.id, `${path}.id`, 60, true); text(a.name, `${path}.name`, 40, true); text(a.desc, `${path}.desc`, 1000);
    if (a.group !== undefined && !["common", "weapon", "spell", "feature"].includes(a.group)) fail(`${path}.group`, "只能是 common、weapon、spell、feature");
    if (!COSTS.includes(a.cost)) fail(`${path}.cost`, "只能是 action、bonus、reaction、free");
    if (!["attack", "save", "heal", "note"].includes(a.kind)) fail(`${path}.kind`, "只能是 attack、save、heal、note");
    amount(a.toHit, `${path}.toHit`, -20, 40);
    for (const key of ["reach", "range", "longRange"] as const) amount(a[key], `${path}.${key}`, 0, 5000);
    list(a.damage, `${path}.damage`, 8).forEach((d, j) => { dice(d?.dice, `${path}.damage[${j}].dice`); text(d.type, `${path}.damage[${j}].type`, 12, true); });
    if (a.kind === "heal") dice(a.heal, `${path}.heal`);
    if (a.kind === "save") { if (!["str", "dex", "con", "int", "wis", "cha"].includes(a.save?.ability)) fail(`${path}.save.ability`, "属性无效"); amount(a.save.dc ?? NaN, `${path}.save.dc`, 1, 40); }
    if (a.area) { if (!["sphere", "cone", "line"].includes(a.area.shape)) fail(`${path}.area.shape`, "只能是 sphere、cone、line"); amount(a.area.size ?? NaN, `${path}.area.size`, 5, 500); amount(a.area.width, `${path}.area.width`, 5, 100); }
    list(a.statuses, `${path}.statuses`, 8).forEach((s, j) => text(s, `${path}.statuses[${j}]`, 60, true));
  });
  list(p.hooks, "hooks", 100).forEach((h, i) => {
    const path = `hooks[${i}]`;
    known(h, path, ["on", "when", "do"]);
    if (!EVENTS.includes(h.on)) fail(`${path}.on`, `只能是 ${EVENTS.join("、")}`);
    if (h.when !== undefined) { text(h.when, `${path}.when`, 300, true); expression(h.when, `${path}.when`); }
    effectList(h.do, `${path}.do`);
  });
  list(p.reactions, "reactions", 40).forEach((r, i) => {
    const path = `reactions[${i}]`;
    known(r, path, ["id", "name", "on", "when", "requires", "cost", "slot", "auto", "do"]);
    text(r.id, `${path}.id`, 60, true); text(r.name, `${path}.name`, 40, true); amount(r.slot, `${path}.slot`, 1, 9);
    if (!TRIGGERS.includes(r.on)) fail(`${path}.on`, `只能是 ${TRIGGERS.join("、")}`);
    if (r.when !== undefined) { text(r.when, `${path}.when`, 300, true); expression(r.when, `${path}.when`); }
    if (r.cost !== undefined && !COSTS.includes(r.cost)) fail(`${path}.cost`, `只能是 ${COSTS.join("、")}`);
    if (r.auto !== undefined && typeof r.auto !== "boolean") fail(`${path}.auto`, "只能是 true 或 false");
    list(r.requires, `${path}.requires`, 12).forEach((n, j) => text(n, `${path}.requires[${j}]`, 40, true));
    effectList(r.do, `${path}.do`);
  });
  return p;
}

export interface Rules {
  diagonal: "5" | "5-10-5";
  opportunity: boolean;
  actions: Action[];
  statuses: NonNullable<RulePlugin["statuses"]>;
  reactions: Reaction[];
  test(when: string, scope: Scope): boolean;
  fire(on: HookEvent, scope: Scope): (Effect & { source: string })[];
}

export function rulesOf(installed: InstalledPlugin[]): Rules {
  const active = [corePlugin, ...installed.filter(p => p.enabled).map(p => p.plugin)];
  const actions = new Map<string, Action>();
  let diagonal: Rules["diagonal"] = "5", opportunity = true;
  for (const p of active) {
    for (const a of p.actions ?? []) actions.set(a.id, { group: "common", ...a });
    diagonal = p.settings?.diagonal ?? diagonal;
    opportunity = p.settings?.opportunityAttacks ?? opportunity;
  }
  const hooks = active.flatMap(p => (p.hooks ?? []).map(h => ({ ...h, source: p.name })));
  return {
    diagonal, opportunity, actions: [...actions.values()], statuses: active.flatMap(p => p.statuses ?? []),
    reactions: [...new Map(active.flatMap(p => p.reactions ?? []).map(r => [r.id, r])).values()],
    test,
    fire: (on, scope) => hooks.filter(h => h.on === on && (!h.when || test(h.when, scope))).flatMap(h => h.do.map(e => ({ ...e, source: h.source }))),
  };
}

export function readPlugins(metadata: Record<string, unknown>): InstalledPlugin[] {
  const raw = metadata[RULES_KEY];
  if (!Array.isArray(raw)) return [];
  return raw.flatMap(row => { try { return [{ enabled: !!row.enabled, plugin: parsePlugin(row.plugin) }]; } catch { return []; } });
}

export const writePlugins = (plugins: InstalledPlugin[]) => OBR.scene.setMetadata({ [RULES_KEY]: plugins });

export function facts(u: Unit): Scope {
  return {
    name: u.name, side: u.side, hp: u.hp ?? 0, maxHp: u.maxHp, tempHp: u.tempHp, ac: u.ac, speed: u.speed, size: u.size, moved: u.turn.moved,
    bloodied: u.hp !== null && u.hp <= u.maxHp / 2, dodge: !!u.turn.dodge, disengage: !!u.turn.disengage, dash: !!u.turn.dash, hidden: !!u.turn.hide, dc: u.dc,
    statuses: u.statuses.flatMap(s => [s.id, s.name]), ...u.abilities,
  };
}

export const valueOf = (effect: Effect, scope: Scope): number => evaluate(effect.value!, scope);

/** The GM's own copy travels into scenes that have no rules yet. */
export async function carryRules(metadata: Record<string, unknown>): Promise<void> {
  const own = localStorage.getItem(RULES_KEY);
  if (own && metadata[RULES_KEY] === undefined) await writePlugins(readPlugins({ [RULES_KEY]: JSON.parse(own) }));
}
export const keepRules = (metadata: Record<string, unknown>) => localStorage.setItem(RULES_KEY, JSON.stringify(readPlugins(metadata)));
