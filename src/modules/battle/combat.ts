import { bonusOf, type Check as Test } from "./checks";
import { broadcastDiceRoll } from "../dice";
import type { DieResult } from "../dice/types";
import { approach, cover, distance, inArea, areaPolygon, route, type Cover, type Field, type Route } from "./geometry";
import type { Scope } from "./expr";
import { HAZARD } from "./hazard";
import { facts, valueOf, type Effect, type Rules, type Trigger } from "./rules";
import { average, chance, d20, roll } from "./roll";
import { modifier } from "./unit";
import { ABILITY_NAMES, type Ability, type Action, type LogEntry, type Op, type Unit } from "./types";
import type { Vec2 } from "../follow/pathfinding";

export interface Moment {
  on: Trigger; source: Unit | null; target: Unit | null;
  /** Shown to whoever is asked to react. */
  text: string;
  scope: Scope;
  only?: string[];
}
export interface Hurt { id: string; amount: number; types: string[] }
export interface Ctx {
  units: Unit[]; field: Field; rules: Rules; inCombat: boolean;
  /** Units that already reacted within the current action. */
  used: Set<string>;
  moment(m: Moment): Promise<Effect[]>;
}
export const COVER_NAMES: Record<Cover, string> = { none: "", half: "半身掩护", three: "四分之三掩护", total: "全身掩护" };

const hostile = (a: Unit, b: Unit) => a.side !== b.side;
export const active = (u: Unit) => u.hp !== 0 && !u.statuses.some(s => ["昏迷", "麻痹", "震慑", "眩晕", "石化", "失能"].includes(s.name));

function scope(ctx: Ctx, attacker: Unit, target: Unit, action: Action, from: Vec2) {
  const { field, rules, units } = ctx, feet = distance(from, attacker.size, target.center, target.size, field, rules.diagonal);
  const near = (u: Unit, p: Vec2, size: number) => distance(p, size, u.center, u.size, field, rules.diagonal) <= 5;
  const reach = action.reach ?? 0, ranged = !!action.range && feet > reach;
  const flanked = units.some(u => u.id !== attacker.id && u.id !== target.id && !hostile(u, attacker) && active(u) && near(u, target.center, target.size)
    && Math.sign(Math.round((u.center.x - target.center.x) / field.dpi)) === -Math.sign(Math.round((from.x - target.center.x) / field.dpi))
    && Math.sign(Math.round((u.center.y - target.center.y) / field.dpi)) === -Math.sign(Math.round((from.y - target.center.y) / field.dpi)));
  return {
    attacker: facts(attacker), target: facts(target), self: facts(attacker), action: action.name, spell: action.group === "spell", distance: feet, ranged,
    longRange: ranged && feet > (action.range ?? 0), threatened: ranged && units.some(u => hostile(u, attacker) && active(u) && near(u, from, attacker.size)),
    flanked, cover: cover(from, attacker.size, target.center, target.size, field) as string,
  };
}

export interface Check {
  feet: number;
  cover: Cover;
  advantage: "adv" | "dis" | "none";
  toHit: number;
  extra: string[];
  ac: number;
  crit: boolean;
  chance: number;
  damage: number;
  reasons: string[];
  route?: Route;
  blocked?: string;
}

const signed = (n: number) => n < 0 ? String(n) : `+${n}`;
const settle = (adv: number, dis: number) => adv && !dis ? "adv" as const : dis && !adv ? "dis" as const : "none" as const;
const reasonsOf = (effects: Effect[]) => [...new Set(effects.flatMap(e => e.reason ?? []))];

export function speedOf(unit: Unit, rules: Rules): number {
  const self = { ...facts(unit) };
  for (const e of rules.fire("move.before", { self })) if (e.op === "speed") self.speed = Math.max(0, valueOf(e, { self, speed: self.speed as number }));
  return (self.speed as number) * (unit.turn.dash ? 2 : 1);
}
export const movesLeft = (unit: Unit, ctx: Ctx) => ctx.inCombat ? Math.max(0, speedOf(unit, ctx.rules) - unit.turn.moved) : Infinity;

export function spent(unit: Unit, action: Action, inCombat: boolean): string | null {
  if (!inCombat || action.cost === "free") return null;
  if (action.cost === "action" && unit.turn.action && !(action.group === "weapon" && unit.turn.attacks)) return "动作已用完";
  if (action.cost === "bonus" && unit.turn.bonus) return "附赠动作已用完";
  if (action.cost === "reaction" && unit.turn.reaction) return "反应已用完";
  return null;
}

/** Distance check shared by every targeted action; walks closer when out of reach. */
export function place(ctx: Ctx, unit: Unit, target: Unit, action: Action): { from: Vec2; route?: Route; blocked?: string } {
  const reach = Math.max(action.reach ?? 0, action.longRange ?? action.range ?? 0);
  if (unit.id === target.id) return { from: unit.center };
  if (!reach) return { from: unit.center, ...(action.kind !== "note" && action.kind !== "save" && { blocked: "只能对自己使用" }) };
  const ok = distance(unit.center, unit.size, target.center, target.size, ctx.field, ctx.rules.diagonal) <= reach
    && cover(unit.center, unit.size, target.center, target.size, ctx.field) !== "total";
  if (ok) return { from: unit.center };
  const walk = approach(unit, target, reach, ctx.units, ctx.field, ctx.rules);
  if (!walk) return { from: unit.center, blocked: "没有可用位置" };
  return { from: walk.points[walk.points.length - 1], route: walk, ...(walk.feet > movesLeft(unit, ctx) && { blocked: `需要移动 ${Math.round(walk.feet)} 尺` }) };
}

export function check(ctx: Ctx, attacker: Unit, target: Unit, action: Action, reaction = false): Check {
  const spot = reaction ? { from: attacker.center } : place(ctx, attacker, target, action), s = scope(ctx, attacker, target, action, spot.from);
  const effects = ctx.rules.fire("attack.before", s);
  const count = (op: Effect["op"]) => effects.filter(e => e.op === op).length;
  const advantage = settle(count("advantage"), count("disadvantage"));
  const extra = effects.filter(e => e.op === "bonus").map(e => e.value!), ac = target.ac + effects.filter(e => e.op === "ac").reduce((n, e) => n + valueOf(e, s), 0);
  const toHit = action.toHit ?? 0, block = effects.find(e => e.op === "block");
  const blocked = (reaction ? undefined : spot.blocked) ?? (block && (block.reason ?? "规则禁止"));
  return {
    feet: s.distance, cover: s.cover as Cover, advantage, toHit, extra, ac, crit: !!count("crit"),
    chance: chance(ac - toHit - extra.reduce((n, e) => n + average(e), 0), advantage),
    damage: (action.damage ?? []).reduce((n, d) => n + average(d.dice), 0), reasons: reasonsOf(effects), ...("route" in spot && spot.route && { route: spot.route }), ...(blocked && { blocked }),
  };
}

export interface Outcome { ops: Op[]; hurt: Hurt[]; entry: Omit<LogEntry, "id" | "ts"> }
export interface Roller { id: string; hidden: boolean }

const sum = (dice: DieResult[]) => dice.reduce((n, d) => n + (d.loser ? 0 : d.subtract ? -d.value : d.value), 0);

export async function show(unit: Unit, dice: DieResult[], mod: number, label: string, roller: Roller, group?: string) {
  if (!dice.length) return;
  await broadcastDiceRoll({
    itemId: unit.item.id, dice, winnerIdx: dice.length === 1 || dice[1]?.loser ? 0 : -1, modifier: mod, label, rollerId: roller.id,
    hidden: roller.hidden, rollId: `battle-${crypto.randomUUID()}`, autoDismiss: true, ...(group && { collectiveId: group }),
  });
}

const scaled = (action: Action, level?: number) => {
  const up = Math.max(0, (level ?? 0) - (action.level ?? 0));
  return up && action.upcast ? Array.from({ length: up }, () => action.upcast!).join("+") : "";
};

/** Rolls every damage part once; resistances are settled per target. */
export function rollDamage(damage: { dice: string; type: string }[], crit = false) {
  return damage.map(d => ({ type: d.type, roll: roll(d.dice, crit) }));
}
function damageOf(action: Action, level?: number) {
  const extra = scaled(action, level);
  return (action.damage ?? []).map((d, i) => i || !extra ? d : { ...d, dice: `${d.dice}+${extra}` });
}

export interface Settled { amount: number; text: string; types: string[] }
export function settleDamage(ctx: Pick<Ctx, "rules">, parts: { type: string; roll: { total: number } }[], target: Unit, base: object, factor = 1): Settled {
  let amount = 0;
  const words: string[] = [], types: string[] = [];
  for (const p of parts) {
    let n = Math.max(0, p.roll.total) * factor;
    const s = { ...base, target: facts(target), type: p.type, amount: n };
    for (const e of ctx.rules.fire("damage.before", s)) if (e.op === "multiply") n *= valueOf(e, s);
    const [word, times] = target.immune.includes(p.type) ? ["免疫", 0] : target.resist.includes(p.type) ? ["抗性", 0.5] : target.vulnerable.includes(p.type) ? ["易伤", 2] : ["", 1];
    n = Math.floor(n * (times as number));
    amount += n;
    if (n) types.push(p.type);
    words.push(`${n} ${p.type}`.trim() + (word && `（${word}）`));
  }
  return { amount, text: words.join(" + "), types };
}

/** Lets reactions change damage before it lands. */
export async function soften(ctx: Ctx, source: Unit, target: Unit, done: Settled, byAttack: boolean): Promise<Settled> {
  if (!done.amount) return done;
  const changes = await ctx.moment({ on: "damage.before", source, target, text: `${target.name} 将受到 ${done.text} 伤害`, scope: { amount: done.amount, byAttack, damage: { statuses: done.types } } });
  let amount = done.amount;
  for (const e of changes) { if (e.op === "multiply") amount *= Number(e.value); if (e.op === "bonus") amount += roll(e.value!).total; }
  amount = Math.max(0, Math.floor(amount));
  return amount === done.amount ? done : { ...done, amount, text: `${done.text} → ${amount}` };
}

function applied(effects: Effect[], attacker: Unit, target: Unit, ops: Op[], details: string[]) {
  for (const e of effects) {
    const id = e.to === "attacker" || e.to === "self" ? attacker.id : target.id;
    if (e.op === "addStatus") ops.push({ kind: "status", id, add: [e.value!], rounds: e.rounds });
    if (e.op === "removeStatus") ops.push({ kind: "status", id, remove: [e.value!] });
    if (e.op === "heal") ops.push({ kind: "heal", id, amount: roll(e.value!).total });
    if (e.op === "log") details.push(e.value!);
  }
}

const by = (attacker: Unit, action: Action, verb: string) => attacker.id === HAZARD ? action.name : `${attacker.name} ${verb}${action.name}`;

export async function attack(ctx: Ctx, attacker: Unit, target: Unit, action: Action, roller: Roller, level?: number, reaction = false): Promise<Outcome> {
  const c = check(ctx, attacker, target, action, reaction), s = scope(ctx, attacker, target, action, attacker.center);
  const main = d20(c.advantage), extra = c.extra.map(e => roll(e));
  const dice = [...main.dice, ...extra.flatMap(r => r.dice)], mod = c.toHit + extra.reduce((n, r) => n + r.modifier, 0), natural = main.face === 20;
  let total = sum(dice) + mod, ac = c.ac, hit = natural || (main.face !== 1 && total >= ac);
  await show(attacker, dice, mod, `${action.name} 命中`, roller);
  const crit = hit && (natural || c.crit), ops: Op[] = [], hurt: Hurt[] = [];
  const detail = [`${main.face}${signed(total - main.face)} = ${total}`, `${Math.round(c.feet)} 尺`, COVER_NAMES[c.cover], { adv: "优势", dis: "劣势", none: "" }[c.advantage], c.reasons.join("、")].filter(Boolean);
  const changes = await ctx.moment({ on: hit ? "attack.hit" : "attack.miss", source: attacker, target, text: `${by(attacker, action, "的")}${hit ? crit ? "重击" : "命中" : "未命中"} ${target.name}（${total}）`, scope: { total, ac, crit, ranged: s.ranged, byAttack: true } });
  for (const e of changes) { if (e.op === "ac") ac += Number(e.value); if (e.op === "bonus") total += roll(e.value!).total; }
  hit = !changes.some(e => e.op === "block") && (natural || (main.face !== 1 && total >= ac));
  let text = `${by(attacker, action, "用")}攻击 ${target.name}：未命中`;
  if (hit) {
    const effects = ctx.rules.fire("attack.hit", { ...s, crit });
    const parts = rollDamage([...damageOf(action, level), ...effects.filter(e => e.op === "damage").map(e => ({ dice: e.value!, type: e.type ?? "" }))], crit);
    await show(target, parts.flatMap(p => p.roll.dice), parts.reduce((n, p) => n + p.roll.modifier, 0), `${action.name} 伤害`, { ...roller, hidden: roller.hidden || !target.item.visible });
    const done = await soften(ctx, attacker, target, settleDamage(ctx, parts, target, s), true);
    if (done.amount) { ops.push({ kind: "damage", id: target.id, amount: done.amount }); hurt.push({ id: target.id, amount: done.amount, types: done.types }); }
    if (action.statuses?.length) ops.push({ kind: "status", id: target.id, add: action.statuses });
    applied(effects, attacker, target, ops, detail);
    text = `${by(attacker, action, "用")}${crit ? "重击" : "命中"} ${target.name}，造成 ${done.text || 0} 伤害`;
  }
  return { ops, hurt, entry: { gm: attacker.secret && !attacker.item.visible || !target.item.visible, kind: "attack", text, detail: detail.join(" · ") } };
}

function saveCheck(ctx: Ctx, attacker: Unit, target: Unit, action: Action, origin: Vec2) {
  const ability = action.save!.ability, s = { ...scope(ctx, attacker, target, action, attacker.center), ability, cover: cover(origin, 1, target.center, target.size, ctx.field) as string };
  const effects = ctx.rules.fire("save.before", s), count = (op: Effect["op"]) => effects.filter(e => e.op === op).length;
  return { effects, advantage: settle(count("advantage"), count("disadvantage")), extra: effects.filter(e => e.op === "bonus").map(e => e.value!), fail: !!count("fail") };
}

export function saveChance(ctx: Ctx, attacker: Unit, target: Unit, action: Action, origin: Vec2): number {
  const c = saveCheck(ctx, attacker, target, action, origin);
  return c.fail ? 1 : 1 - chance(action.save!.dc - target.saves[action.save!.ability] - c.extra.reduce((n, e) => n + average(e), 0), c.advantage, false);
}

export interface SaveRoll { passed: boolean; total: number; text: string }
async function rollSave(ctx: Ctx, attacker: Unit, target: Unit, action: Action, origin: Vec2, roller: Roller, group?: string): Promise<SaveRoll> {
  const { ability, dc } = action.save!, c = saveCheck(ctx, attacker, target, action, origin), main = d20(c.advantage), extra = c.extra.map(e => roll(e));
  const dice = [...main.dice, ...extra.flatMap(r => r.dice)], mod = target.saves[ability] + extra.reduce((n, r) => n + r.modifier, 0), total = sum(dice) + mod;
  if (!c.fail) await show(target, dice, mod, `${ABILITY_NAMES[ability]}豁免`, { ...roller, hidden: roller.hidden || !target.item.visible }, group);
  return { passed: !c.fail && total >= dc, total, text: `${target.name} ${c.fail ? "自动失败" : total}${c.effects.length ? `（${reasonsOf(c.effects).join("、")}）` : ""}` };
}
export const rollD20Save = async (ctx: Ctx, attacker: Unit, target: Unit, ability: Ability, dc: number, roller: Roller) => {
  const s = await rollSave(ctx, attacker, target, { id: "", name: "", group: "feature", cost: "free", kind: "save", save: { ability, dc, half: false } }, attacker.center, roller);
  return { ...s, text: `${ABILITY_NAMES[ability]}豁免 DC ${dc}：${s.text}` };
};

/** Saves for every target together; an action without a save simply lands. */
export async function saves(ctx: Ctx, attacker: Unit, targets: Unit[], action: Action, origin: Vec2, roller: Roller): Promise<Map<string, SaveRoll>> {
  const group = targets.length > 1 ? crypto.randomUUID() : undefined, out = new Map<string, SaveRoll>();
  if (action.save) for (const t of targets) out.set(t.id, await rollSave(ctx, attacker, t, action, origin, roller, group));
  return out;
}

export async function save(ctx: Ctx, attacker: Unit, targets: Unit[], action: Action, origin: Vec2, roller: Roller, level?: number): Promise<Outcome> {
  const parts = rollDamage(damageOf(action, level)), rolls = await saves(ctx, attacker, targets, action, origin, roller);
  if (parts.length) await show(attacker, parts.flatMap(p => p.roll.dice), parts.reduce((n, p) => n + p.roll.modifier, 0), `${action.name} 伤害`, roller);
  const rows = await Promise.all(targets.map(async target => {
    const ops: Op[] = [], r = rolls.get(target.id);
    let passed = !!r?.passed;
    if (r && !passed) passed = (await ctx.moment({ on: "save.failed", source: attacker, target, text: `${target.name} 对${action.name}的豁免失败（${r.total}）`, scope: { total: r.total, dc: action.save!.dc, ability: action.save!.ability } }))
      .some(e => e.op === "succeed" || e.op === "bonus" && r.total + roll(e.value!).total >= action.save!.dc);
    const s = scope(ctx, attacker, target, action, attacker.center);
    const done = parts.length && (!passed || action.save?.half) ? await soften(ctx, attacker, target, settleDamage(ctx, parts, target, s, passed ? 0.5 : 1), false) : { amount: 0, text: "", types: [] };
    if (done.amount) ops.push({ kind: "damage", id: target.id, amount: done.amount });
    if (!passed && action.statuses?.length) ops.push({ kind: "status", id: target.id, add: action.statuses });
    const line = [r && (passed ? "豁免成功" : "豁免失败"), done.text && `受到 ${done.text} 伤害`, !passed && action.statuses?.length && !parts.length && !r && `获得${action.statuses.join("、")}`].filter(Boolean).join("，");
    return { ops, line: `${target.name}${line}`, detail: r?.text, hurt: done.amount ? [{ id: target.id, amount: done.amount, types: done.types }] : [] };
  }));
  return {
    ops: rows.flatMap(r => r.ops), hurt: rows.flatMap(r => r.hurt),
    entry: {
      gm: !attacker.item.visible || targets.some(t => !t.item.visible), kind: "save", text: `${by(attacker, action, "使用 ")}：${rows.map(r => r.line).join("；") || "没有目标"}`,
      ...(action.save && { detail: [`${ABILITY_NAMES[action.save.ability]}豁免 DC ${action.save.dc}`, ...rows.map(r => r.detail)].filter(Boolean).join(" · ") }),
    },
  };
}

export async function heal(unit: Unit, target: Unit, action: Action, roller: Roller, level?: number): Promise<Outcome> {
  const extra = scaled(action, level), r = roll(extra ? `${action.heal}+${extra}` : action.heal!);
  await show(unit, r.dice, r.modifier, action.name, roller);
  return { hurt: [], ops: [{ kind: "heal", id: target.id, amount: Math.max(0, r.total) }], entry: { gm: !unit.item.visible, kind: "heal", text: `${unit.name} 对 ${target.name} 使用 ${action.name}，恢复 ${Math.max(0, r.total)} 点生命` } };
}

export async function stealth(unit: Unit, roller: Roller): Promise<Outcome> {
  const main = d20("none"), mod = modifier(unit.abilities.dex);
  await show(unit, main.dice, mod, "隐匿", { ...roller, hidden: true });
  return { ops: [], hurt: [], entry: { gm: true, kind: "roll", text: `${unit.name} 躲藏：${main.face + mod}`, detail: `${main.face}${signed(mod)}` } };
}

export function victims(ctx: Ctx, unit: Unit, action: Action, point: Vec2): { polygon: Vec2[]; hit: Unit[] } {
  const area = action.area!, polygon = areaPolygon(area, unit.center, point, ctx.field), origin = area.shape === "sphere" ? point : unit.center;
  return { polygon, hit: ctx.units.filter(u => (area.shape === "sphere" || u.id !== unit.id) && u.hp !== 0 && inArea(u, polygon, origin, ctx.field)) };
}

/** Longest part of a route that fits the budget and ends on a free cell. */
export function within(ctx: Ctx, unit: Unit, full: Route, feet: number): Route {
  let points = full.points;
  while (points.length > 1) {
    const r = route(unit, points[points.length - 1], ctx.units, ctx.field, ctx.rules);
    if (r && r.feet <= feet) return r;
    points = points.slice(0, -1);
  }
  return { points, feet: 0 };
}

export function costPatch(unit: Unit, action: Action) {
  if (action.cost === "free") return {};
  if (action.cost !== "action") return { [action.cost]: true };
  if (action.group !== "weapon") return { action: true, attacks: 0 };
  return { action: true, attacks: unit.turn.action ? Math.max(0, (unit.turn.attacks ?? 0) - 1) : unit.attacks - 1 };
}


export interface Tried { total: number; fail: boolean; text: string }
/** Rolls an ability, skill or saving throw outside of an attack. */
export async function tryCheck(ctx: Ctx, unit: Unit, check: Test, lean: "adv" | "dis" | "none", bonus: string, roller: Roller): Promise<Tried> {
  const save = check.kind === "save", self = facts(unit), effects = ctx.rules.fire(save ? "save.before" : "check.before", { self, target: self, attacker: {}, ability: check.ability, skill: check.id, cover: "none" });
  const count = (op: Effect["op"]) => effects.filter(e => e.op === op).length, reasons = reasonsOf(effects), name = `${check.name}${save ? "" : "检定"}`;
  if (count("fail")) return { total: 0, fail: true, text: reasons.join("、") };
  const main = d20(settle(count("advantage") + (lean === "adv" ? 1 : 0), count("disadvantage") + (lean === "dis" ? 1 : 0))), extra = [...effects.filter(e => e.op === "bonus").map(e => e.value!), ...(bonus.trim() ? [bonus] : [])].map(e => roll(e));
  const dice = [...main.dice, ...extra.flatMap(r => r.dice)], own = bonusOf(unit, check), mod = own + extra.reduce((n, r) => n + r.modifier, 0);
  await show(unit, dice, mod, name, roller);
  return { total: sum(dice) + mod, fail: false, text: [`${main.dice.map(d => d.value).join(" / ")} ${own < 0 ? "−" : "+"} ${Math.abs(own)}`, ...extra.map(r => `${r.expression}${r.dice.length ? ` = ${r.total}` : ""}`), ...reasons].join("，") };
}
