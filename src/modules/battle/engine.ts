import OBR, { type Player } from "@owlbear-rodeo/sdk";
import { active, attack, rollD20Save, rollDamage, settleDamage, show, type Ctx, type Hurt, type Moment, type Outcome } from "./combat";
import type { Scope } from "./expr";
import { getInitiativeData } from "../initiative/utils/metadata";
import { cover, distance } from "./geometry";
import { HAZARD } from "./hazard";
import { roll } from "./roll";
import { facts, valueOf, type Effect, type EffectOp, type Reaction } from "./rules";
import { ASK_MS, BC_ANSWER, BC_ASK, type Action, type Ask, type LogEntry, type Op, type Unit } from "./types";
import { slots, type Slot } from "./unit";

const COST_NAMES = { action: "动作", bonus: "附赠动作", reaction: "反应", free: "" };

export interface Host {
  me(): string;
  gm(): boolean;
  party(): Player[];
  commit(ops: Op[], entry: Omit<LogEntry, "id" | "ts">): Promise<void>;
  waiting(on: boolean): void;
}

const bare = (name: string) => name.replace(/[（(][^（()）]*[）)]\s*$/, "").trim().toLowerCase();
const slotFor = (unit: Unit, r: Reaction): Slot | undefined => r.slot ? slots(unit).find(s => s.level >= r.slot! && s.current > 0) : undefined;

export function engine(host: Host) {
  let open = 0;

  function scopeOf(ctx: Ctx, m: Moment, unit: Unit): Scope {
    const real = m.source && m.source.id !== HAZARD ? m.source : null, feet = (to: Unit | null) => to ? distance(unit.center, unit.size, to.center, to.size, ctx.field, ctx.rules.diagonal) : 0;
    return {
      byAttack: false, ...m.scope, self: facts(unit), attacker: real ? facts(real) : {}, target: m.target ? facts(m.target) : {},
      isTarget: unit.id === m.target?.id, isAttacker: unit.id === real?.id, isFoe: !!real && real.side !== unit.side, isAlly: !!m.target && m.target.side === unit.side,
      distance: feet(real ?? m.target), near: feet(m.target),
    };
  }

  function weapon(ctx: Ctx, unit: Unit, foe: Unit): Action | undefined {
    const feet = distance(unit.center, unit.size, foe.center, foe.size, ctx.field, ctx.rules.diagonal), own = unit.actions.filter(a => a.kind === "attack" && a.group === "weapon");
    return own.find(a => (a.reach ?? 0) >= feet) ?? own.find(a => (a.range ?? 0) >= feet);
  }

  function usable(ctx: Ctx, m: Moment, unit: Unit, r: Reaction): boolean {
    if (r.on !== m.on || m.only && !m.only.includes(unit.id)) return false;
    const cost = r.cost ?? "reaction";
    if (cost !== "free" && (!active(unit) || ctx.used.has(unit.id) || ctx.inCombat && unit.turn[cost])) return false;
    const foe = m.source && m.source.id !== HAZARD && m.source.id !== unit.id ? m.source : null;
    if (!r.auto && ctx.inCombat && !getInitiativeData(unit.item)) return false;
    if (!r.auto && foe && cover(unit.center, unit.size, foe.center, foe.size, ctx.field) === "total") return false;
    if (r.requires && !unit.actions.some(a => r.requires!.some(n => bare(a.name) === n.toLowerCase()))) return false;
    if (r.slot && slots(unit).length && !slotFor(unit, r)) return false;
    if (r.do.some(e => e.op === "attack") && !(m.source && m.source.id !== unit.id && weapon(ctx, unit, m.source))) return false;
    return !r.when || ctx.rules.test(r.when, scopeOf(ctx, m, unit));
  }

  /** The owner answers when online, otherwise any GM. */
  function responder(unit: Unit): string | null {
    const owner = unit.item.createdUserId, party = host.party();
    if (!host.gm() && owner === host.me() || party.some(p => p.role === "PLAYER" && p.id === owner)) return owner;
    return host.gm() || party.some(p => p.role === "GM") ? "gm" : null;
  }

  const request = async (unit: Unit, text: string, options: Reaction[], pending: Set<string>): Promise<Reaction | null> => {
    const id = await question(unit, text, options.map(r => ({ id: r.id, name: r.name, note: [COST_NAMES[r.cost ?? "reaction"], slotFor(unit, r) && `${slotFor(unit, r)!.level} 环法术位`].filter(Boolean).join(" · ") })), "不反应", pending);
    return options.find(o => o.id === id) ?? null;
  };

  /** Puts a choice to whoever plays the creature; null when declined, unanswered or nobody is there. */
  async function question(unit: Unit, text: string, options: Ask["options"], decline: string, pending = new Set<string>()): Promise<string | null> {
    const to = responder(unit);
    if (!to) return null;
    const ask: Ask = {
      id: crypto.randomUUID(), to, unit: unit.name, image: unit.image, text, until: Date.now() + ASK_MS, options, decline,
    };
    pending.add(ask.id);
    host.waiting(++open > 0);
    try {
      return await new Promise<string | null>(done => {
        const end = (r: string | null) => { off(); clearTimeout(timer); done(r); };
        const off = OBR.broadcast.onMessage(BC_ANSWER, e => { const a = e.data as { id: string; option: string | null }; if (a.id === ask.id) end(a.option); });
        const timer = setTimeout(() => end(null), ASK_MS);
        void OBR.broadcast.sendMessage(BC_ASK, ask, { destination: "ALL" }).catch(() => end(null));
      });
    } finally { pending.delete(ask.id); host.waiting(--open > 0); }
  }

  /** Announces an event, lets creatures react and returns what changes the event itself. */
  async function moment(ctx: Ctx, m: Moment): Promise<Effect[]> {
    const ready = ctx.units.flatMap(unit => { const list = ctx.rules.reactions.filter(r => usable(ctx, m, unit, r)); return list.length ? [{ unit, list }] : []; });
    const pending = new Set<string>();
    const changes = await Promise.all(ready.map(async ({ unit, list }) => {
      const ask = list.filter(r => !r.auto), chosen = ask.length ? await request(unit, m.text, ask, pending) : null, out: Effect[] = [];
      for (const r of [...list.filter(r => r.auto), ...(chosen ? [chosen] : [])]) out.push(...await perform(ctx, m, unit, r));
      if (out.some(e => e.op === "block")) for (const id of pending) void OBR.broadcast.sendMessage(BC_ANSWER, { id, option: null }, { destination: "ALL" });
      return out;
    }));
    return changes.flat();
  }

  async function perform(ctx: Ctx, m: Moment, unit: Unit, r: Reaction): Promise<Effect[]> {
    if ((r.cost ?? "reaction") !== "free" && ctx.used.has(unit.id)) return [];
    const scope = scopeOf(ctx, m, unit), cost = r.cost ?? "reaction", slot = slotFor(unit, r), roller = { id: host.me(), hidden: !unit.item.visible };
    const ops: Op[] = [], changes: Effect[] = [], words: string[] = [], detail: string[] = [], hurt: Hurt[] = [];
    let strike: Outcome | undefined, rebound: Unit | undefined;
    if (cost !== "free") { ctx.used.add(unit.id); if (ctx.inCombat) ops.push({ kind: "turn", id: unit.id, patch: { [cost]: true } }); }
    if (slot) ops.push({ kind: "slot", id: unit.id, level: slot.level, current: slot.current, max: slot.max });
    const home: Partial<Record<EffectOp, "attacker" | "self">> = { heal: "self", addStatus: "attacker", removeStatus: "self" };
    for (const e of r.do) {
      const who = { attacker: m.source, target: m.target, self: unit }[e.to ?? home[e.op] ?? "attacker"];
      let factor = 1;
      if (e.save && who) {
        const dc = Math.round(valueOf({ ...e, value: e.dc! }, scope)), s = await rollD20Save(ctx, unit, who, e.save, dc, roller);
        detail.push(s.text);
        if (s.passed && !e.half) { words.push(`${who.name}豁免成功`); continue; }
        if (s.passed) factor = 0.5;
      }
      if (e.op === "damage" && who) {
        const parts = rollDamage([{ dice: e.value!, type: e.type ?? "" }]);
        await show(unit, parts.flatMap(p => p.roll.dice), parts[0].roll.modifier, `${r.name} 伤害`, roller);
        const done = settleDamage(ctx, parts, who, scope, factor);
        words.push(`${who.name}受到 ${done.text} 伤害`);
        if (done.amount) { ops.push({ kind: "damage", id: who.id, amount: done.amount }); hurt.push({ id: who.id, amount: done.amount, types: done.types }); }
      } else if (e.op === "heal" && who) { const amount = Math.max(0, roll(e.value!).total); ops.push({ kind: "heal", id: who.id, amount }); words.push(`${who.name}恢复 ${amount} 点生命`); }
      else if (e.op === "addStatus" && who) { ops.push({ kind: "status", id: who.id, add: [e.value!], rounds: e.rounds }); if (e.value !== r.name) words.push(`${who.name}获得${e.value}`); }
      else if (e.op === "removeStatus" && who) { ops.push({ kind: "status", id: who.id, remove: [e.value!] }); words.push(`${who.name}失去${e.value}`); }
      else if (e.op === "log") words.push(e.value!);
      else if (e.op === "attack" && m.source) {
        const w = weapon(ctx, unit, m.source);
        if (w) { rebound = m.source; strike = await attack(ctx, unit, m.source, { ...w, cost: "reaction" }, roller, undefined, true); }
      } else changes.push(e.op === "multiply" || e.op === "ac" ? { ...e, value: String(valueOf(e, scope)) } : e);
    }
    const text = strike ? `${r.name}：${strike.entry.text}` : r.auto ? `${unit.name} ${r.name}：${words.join("，")}` : `${unit.name} 使用${r.name}${words.length ? `，${words.join("，")}` : ""}`;
    await host.commit([...ops, ...(strike?.ops ?? [])], { gm: !unit.item.visible, kind: strike?.entry.kind ?? "note", text, ...((strike?.entry.detail ?? detail.join(" · ")) && { detail: strike?.entry.detail ?? detail.join(" · ") }) });
    if (strike && rebound) await after(ctx, unit, strike.hurt, true);
    if (hurt.length) await after(ctx, unit, hurt);
    return changes;
  }

  /** Follows up on damage already written to the scene. */
  async function after(ctx: Ctx, source: Unit, hurt: Hurt[], byAttack = false): Promise<void> {
    for (const h of hurt) {
      const was = ctx.units.find(u => u.id === h.id);
      if (!was) continue;
      const target = { ...was, hp: was.hp === null ? null : Math.max(0, was.hp - Math.max(0, h.amount - was.tempHp)) };
      const now: Ctx = { ...ctx, units: ctx.units.map(u => u.id === target.id ? target : u) };
      await moment(now, { on: "damage.after", source, target, text: `${target.name} 受到 ${h.amount} 点伤害`, scope: { amount: h.amount, byAttack, damage: { statuses: h.types } } });
    }
  }

  return { moment, after, question, responder };
}
