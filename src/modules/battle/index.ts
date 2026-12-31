import OBR, { type Item, type Player } from "@owlbear-rodeo/sdk";
import { assetUrl } from "../../asset-base";
import { PANEL_IDS, BC_PANEL_DRAG_END, BC_PANEL_RESET, getPanelOffset, getPanelSize, registerPanelBbox, setPanelOffset, setPanelSize } from "../../utils/panelLayout";
import { setPanelOpen } from "../../utils/panelObstacles";
import { onViewportResize } from "../../utils/viewportAnchor";
import { BROADCAST_DICE_ROLL, isGlobalDarkRollEnabled, type DiceRollPayload } from "../dice";
import { bubblesFromItem, CC_BIND_KEY } from "../hpBar/target";
import { BROADCAST_END_TURN_REQUEST, COMBAT_STATE_KEY } from "../initiative/utils/constants";
import { readZone, TRICKSTER_KEY, type TricksterMeta, type ZoneTrigger } from "../trickster/types";
import { getInitiativeData } from "../initiative/utils/metadata";
import type { Vec2 } from "../follow/pathfinding";
import { attack, check, costPatch, COVER_NAMES, heal, movesLeft, place, save, saveChance, soften, speedOf, spent, stealth, tryCheck, victims, within, type Ctx, type Outcome } from "./combat";
import { applyOps, revert } from "./commit";
import { bonusOf, CHECKS, type Check } from "./checks";
import { engine } from "./engine";
import { hazardAction, hazardUnit } from "./hazard";
import { distance, measure, provoked, reachable, readField, route, type Field, type Route } from "./geometry";
import { compose, readCloud, readLocal, saveLocal, upload } from "./log";
import { draw, erase, type Drawing } from "./overlay";
import { d20, roll } from "./roll";
import { BAR_W, barHeight, PHONE, saveRows } from "./size";
import { carryRules, facts, keepRules, readPlugins, rulesOf, type Rules } from "./rules";
import {
  ASK_MS, BATTLE, BC_AIM, BC_ANSWER, BC_ASK, BC_COMMAND, BC_COMMIT, BC_LOG, BC_STATE, BC_STATE_QUERY, BC_TIP, RULES_KEY, TURN_KEY,
  type Action, type Ask, type BarState, type Command, type Commit, type HurtRow, type LogEntry, type Op, type Target, type Tip, type Undo, type Unit,
} from "./types";
import { isUnit, loadCard, loadUnits, readWorld, slots, type World } from "./unit";

const TOOL = `${BATTLE}/tool`, MODE = `${BATTLE}/mode`, BAR = `${BATTLE}/bar`, SELECT_TOOL = "rodeo.owlbear.tool/select";
const BC_CARD_UPDATED = "com.obr-suite/cc-card-updated";
const STEP_MS = 110;
const RED = "#ff8d7a", GOLD = "#f3d58a", GREEN = "#9ddf9a";

let alive = false, ready = false, unsubs: (() => void)[] = [];
let me = "", gm = false, connection = "", party: Player[] = [];
let items: Item[] = [], metadata: Record<string, any> = {}, version = 0;
let cache: { version: number; load: Promise<{ units: Unit[]; world: World; rules: Rules }> } | null = null;
let field: { at: number; load: Promise<Field> } | null = null;
let selection: string[] = [], chosen: string | null = null, activeId: string | null = null;
let aim: { unitId: string; action: Action; level?: number } | null = null, toolOn = false, busy = false;
let pointer: { at: Vec2; free: boolean } | null = null, previewing = false, previewKey = "";
let asks: Ask[] = [], waiting = false, target: Target | null = null, move: number | null = null, reach: { key: string; loops: Vec2[][] } = { key: "", loops: [] }, tip: Tip | null = null;
const noticed = new Set<string>();
const hpSeen = new Map<string, number>(), walked = new Map<string, number>(), placed = new Map<string, Vec2>(), moving = new Set<string>();

const entry = (e: Omit<LogEntry, "id" | "ts">): LogEntry => ({ ...e, id: crypto.randomUUID(), ts: Date.now() });
const local = (channel: string, data: unknown) => OBR.broadcast.sendMessage(channel, data, { destination: "LOCAL" }).catch(() => {});
const notify = (text: string) => void OBR.notification.show(text, "WARNING").catch(() => {});
const controls = (item: Item | undefined) => !!item && isUnit(item) && (gm || item.createdUserId === me);
const inCombat = () => !!metadata[COMBAT_STATE_KEY]?.inCombat;
const itemOf = (id: string | null) => items.find(i => i.id === id);

/** One client writes shared state: the first GM connection, else the first player. */
function recorder(): boolean {
  const all = [{ gm, id: connection }, ...party.map(p => ({ gm: p.role === "GM", id: p.connectionId }))];
  const pool = all.some(p => p.gm) ? all.filter(p => p.gm) : all;
  return pool.map(p => p.id).sort()[0] === connection;
}

function load() {
  if (cache?.version !== version) {
    const at = version, rows = items;
    cache = { version: at, load: readWorld().then(async world => { const rules = rulesOf(readPlugins(world.metadata)); return { world, rules, units: await loadUnits(rows, world, rules) }; }) };
    cache.load.catch(() => { if (cache?.version === at) cache = null; });
  }
  return cache.load;
}
async function context(): Promise<Ctx & { world: World }> {
  if (!field || Date.now() - field.at > 1000) field = { at: Date.now(), load: readField() };
  const [{ units, world, rules }, f] = await Promise.all([load(), field.load]);
  const ctx: Ctx = { units, rules, field: f, inCombat: inCombat(), used: new Set(), moment(m) { return events.moment(this, m); } };
  return { ...ctx, world };
}

const events = engine({
  me: () => me, gm: () => gm, party: () => party, commit: (ops, e) => commit(ops, e),
  waiting: on => { waiting = on; publish(); },
});
const pause = (ms: number) => new Promise(done => setTimeout(done, ms));
/** Fresh units after reactions, whose results may be written by another client. */
async function refresh(ctx: Ctx): Promise<Ctx> {
  await pause(500);
  const fresh = await context();
  return { ...fresh, used: ctx.used };
}

let sent = "";
function publish(force = false) {
  const state: BarState = { unitId: chosen, aim: aim?.action.id ?? null, level: aim?.level ?? null, target: aim ? target : null, move: toolOn ? move : null, inCombat: inCombat(), activeId, tool: toolOn, waiting, asks };
  const text = JSON.stringify(state);
  if (force || text !== sent) void local(BC_STATE, state);
  sent = text;
  void syncPanels();
}

function choose(next?: string | null) {
  const fallback = controls(itemOf(activeId)) ? activeId : null, own = gm ? [] : items.filter(controls);
  chosen = (controls(itemOf(next ?? null)) ? next! : null) ?? (controls(itemOf(chosen)) ? chosen : null) ?? fallback ?? (own.length === 1 ? own[0].id : null);
  if (aim && aim.unitId !== chosen) aim = null;
  publish();
}

async function append(e: LogEntry, undo: Undo[] = []) {
  const state: LogEntry[] = undo.length ? [{ id: `${e.id}:state`, ts: e.ts, gm: true, kind: "state", text: "", of: e.id, undo }] : [];
  saveLocal([e, ...state]);
  for (const row of [e, ...state]) upload(row);
  if (!e.gm) await OBR.broadcast.sendMessage(BC_LOG, e, { destination: "REMOTE" }).catch(() => {});
}

async function apply(commit: Commit) {
  const { units, world, rules } = await load();
  try {
    const { undo, hp } = await applyOps(commit.ops, units, world, rules, hpSeen);
    const fallen = units.filter(u => u.hp !== 0 && hp.get(u.id) === 0);
    const merged = new Map<string, Undo>();
    for (const u of [...undo, ...(commit.undo ?? [])]) { const old = merged.get(u.id); merged.set(u.id, { ...old, ...u, metadata: { ...old?.metadata, ...u.metadata } }); }
    const text = fallen.length ? `${commit.entry.text}，${fallen.map(u => u.name).join("、")} 倒下` : commit.entry.text;
    if (commit.reveal?.length) await OBR.scene.items.updateItems(commit.reveal, drafts => {
      for (const d of drafts) { d.visible = true; if (d.metadata[TRICKSTER_KEY]) d.metadata[TRICKSTER_KEY] = { ...d.metadata[TRICKSTER_KEY] as object, visible: true }; }
    });
    await append({ ...commit.entry, text }, [...merged.values()]);
  } catch (error) {
    console.warn("[battle] apply failed", error);
    notify("战斗结果没有写入场景");
  }
}

async function commit(ops: Op[], e: Omit<LogEntry, "id" | "ts">, undo?: Undo[], reveal?: string[]) {
  const value: Commit = { ops, entry: entry(e), ...(undo && { undo }), ...(reveal && { reveal }) };
  if (recorder()) await apply(value);
  else await OBR.broadcast.sendMessage(BC_COMMIT, value, { destination: "REMOTE" });
}

type Zone = TricksterMeta & { id: string; at: Vec2 };
const zones = (): Zone[] => items.flatMap(i => { const z = readZone(i); return z ? [{ ...z, id: i.id, at: i.position }] : []; });
const inZone = (z: Zone, p: Vec2, margin = 0) => Math.hypot(z.at.x - p.x, z.at.y - p.y) <= z.radius + margin;
const armed = (z: Zone, unit: Unit, on: ZoneTrigger) => !(z.oneShot && z.fired) && (z.on ?? ["enter"]).includes(on) && (z.targetMode === "all" || (z.targetMode === "playerOnly") === (unit.side === "party"));

interface Incident { at: number; order: number; foe?: Unit; enter?: Zone; spot?: Zone }
/** Everything that interrupts a move, in the order the path meets it. */
function incidents(ctx: Ctx, unit: Unit, points: Vec2[]): Incident[] {
  const out: Incident[] = ctx.inCombat ? provoked(unit, points, ctx.units, ctx.field, ctx.rules).map(({ foe, at }) => ({ at, order: 1, foe })) : [];
  for (const z of zones()) {
    if (!armed(z, unit, "enter")) continue;
    const enter = points.findIndex((p, i) => i > 0 && inZone(z, p) && !inZone(z, points[i - 1]));
    const near = z.spot && !z.visible && unit.side === "party" && !noticed.has(z.id + unit.id) ? points.findIndex(p => inZone(z, p, ctx.field.dpi * 10 / ctx.field.feet)) : -1;
    if (near >= 0 && !inZone(z, points[near])) out.push({ at: near, order: 0, spot: z });
    if (enter > 0 && (z.hazard || z.pause !== false)) out.push({ at: enter, order: 2, enter: z });
  }
  return out.sort((x, y) => x.at - y.at || x.order - y.order);
}

async function stride(unit: Unit, points: Vec2[], ctx: Ctx): Promise<Unit> {
  const base = unit.item.position, offset = { x: base.x - unit.center.x, y: base.y - unit.center.y }, path = points.map(p => ({ x: p.x + offset.x, y: p.y + offset.y }));
  const end = path[path.length - 1], turn = { ...unit.turn, moved: unit.turn.moved + measure(points, ctx.field, ctx.rules) };
  moving.add(unit.id);
  void erase();
  try {
    const [update, stop] = await OBR.interaction.startItemInteraction(unit.item);
    const total = (path.length - 1) * STEP_MS, start = performance.now();
    await new Promise<void>(done => {
      const timer = setInterval(() => {
        const t = Math.min(1, (performance.now() - start) / total) * (path.length - 1), i = Math.min(path.length - 2, Math.floor(t)), k = t - i;
        update(d => { d.position = { x: path[i].x + (path[i + 1].x - path[i].x) * k, y: path[i].y + (path[i + 1].y - path[i].y) * k }; });
        if (t >= path.length - 1) { clearInterval(timer); done(); }
      }, 33);
    });
    placed.set(unit.id, end);
    await OBR.scene.items.updateItems([unit.id], ([d]) => {
      if (!d) return;
      d.position = end;
      if (ctx.inCombat) d.metadata[TURN_KEY] = turn;
    });
    stop();
  } finally { moving.delete(unit.id); }
  return { ...unit, item: { ...unit.item, position: end }, center: points[points.length - 1], turn: ctx.inCombat ? turn : unit.turn };
}

interface Walk { unit: Unit; ctx: Ctx; done: boolean; undo: Undo; feet: number }
/** Moves along a route, settling every interruption where it happens. */
async function walk(unit: Unit, r: Route, ctx: Ctx): Promise<Walk> {
  const undo: Undo = { id: unit.id, metadata: { [TURN_KEY]: unit.item.metadata[TURN_KEY] ?? null }, position: unit.item.position }, last = r.points.length - 1;
  let at = 0, actor = unit, now = ctx, done = true;
  void erase();
  const go = async (to: number) => {
    if (to > at) actor = await stride(actor, r.points.slice(at, to + 1), now);
    at = to;
    now = { ...now, units: now.units.map(u => u.id === actor.id ? actor : u) };
  };
  for (const { at: stop, foe, spot, enter } of incidents(ctx, unit, r.points)) {
    await go(stop);
    if (foe) {
      const before = now.used.size;
      await now.moment({ on: "move.leave", source: actor, target: actor, only: [foe.id], text: `${actor.name} 离开 ${foe.name} 的触及范围`, scope: {} });
      if (now.used.size > before) {
        now = await refresh(now);
        const fresh = now.units.find(u => u.id === actor.id);
        if (!fresh || fresh.hp === 0 || !speedOf(fresh, now.rules)) { done = false; break; }
        actor = { ...fresh, item: { ...fresh.item, position: actor.item.position }, center: actor.center, turn: actor.turn };
      }
    }
    if (spot) {
      noticed.add(spot.id + actor.id);
      const total = d20("none").face + actor.perception, found = total >= spot.spot!, name = spot.hazard?.name || spot.name || "陷阱";
      await commit([], { gm: !found, kind: "roll", text: found ? `${actor.name} 察觉到${name}` : `${actor.name} 没有察觉${name}`, detail: `察觉 ${total} 对 DC ${spot.spot}` }, undefined, found ? [spot.id] : undefined);
      if (found) { done = at === last; break; }
    }
    if (enter) { done = at === last; break; }
  }
  if (done) await go(last);
  return { unit: actor, ctx: now, done, undo, feet: measure(r.points.slice(0, at + 1), ctx.field, ctx.rules) };
}
const logWalk = (w: Walk) => w.feet ? commit([], { gm: !w.unit.item.visible, kind: "move", text: `${w.unit.name} 移动 ${Math.round(w.feet)} 尺` }, [w.undo]) : Promise.resolve();

/** Strikes a token with a trap or terrain effect; runs on the GM's client. */
export async function springZone(zoneId: string, unitId: string): Promise<void> {
  if (!alive || !ready) return;
  const zone = zones().find(z => z.id === zoneId), ctx = await context(), unit = ctx.units.find(u => u.id === unitId);
  if (!zone?.hazard || !unit) return;
  const name = zone.hazard.name || zone.name || "陷阱", action = hazardAction({ ...zone.hazard, name }), source = hazardUnit(name, unit, itemOf(zone.id), zone.at), roller = { id: me, hidden: !unit.item.visible };
  const outcome = action.kind === "attack" ? await attack(ctx, source, unit, action, roller, undefined, true) : await save(ctx, source, [unit], action, zone.at, roller);
  await commit(outcome.ops, outcome.entry);
  await events.after(ctx, source, outcome.hurt);
}

/** Lands damage the GM has already settled in the damage panel. */
async function hurt(name: string, rows: HurtRow[]) {
  const ctx = await context(), ops: Op[] = [], lines: string[] = [], landed: Outcome["hurt"] = [];
  let secret = false;
  await Promise.all(rows.map(async row => {
    const unit = ctx.units.find(u => u.id === row.id);
    if (!unit) return;
    const parts = row.damage.filter(d => d.amount > 0), done = await soften(ctx, hazardUnit(name, unit), unit, { amount: parts.reduce((n, d) => n + d.amount, 0), text: parts.map(d => `${d.amount} ${d.type}`.trim()).join(" + "), types: parts.map(d => d.type) }, false);
    secret ||= !unit.item.visible;
    if (done.amount) { ops.push({ kind: "damage", id: unit.id, amount: done.amount }); landed.push({ id: unit.id, amount: done.amount, types: done.types }); }
    if (row.statuses?.length) ops.push({ kind: "status", id: unit.id, add: row.statuses });
    lines.push(`${unit.name}${done.text ? `受到 ${done.text} 伤害` : row.statuses?.length ? "" : "没有受伤"}${row.statuses?.length ? `${done.text ? "，" : ""}获得${row.statuses.join("、")}` : ""}`);
  }));
  if (!lines.length) return;
  await commit(ops, { gm: secret, kind: "save", text: `${name}：${lines.join("；")}` });
  for (const h of landed) await events.after(ctx, hazardUnit(name, ctx.units.find(u => u.id === h.id)!), [h]);
}

/** Counterspells and the like; true when the spell goes off. */
async function cast(ctx: Ctx, unit: Unit, target: Unit | null, action: Action, level?: number): Promise<boolean> {
  if (action.group !== "spell") return true;
  const changes = await ctx.moment({ on: "spell.cast", source: unit, target, text: `${unit.name} 施放 ${action.name}`, scope: { level: level ?? action.level ?? 0, spell: action.name } });
  return !changes.some(e => e.op === "block");
}

const under = (units: Unit[], p: Vec2, dpi: number) => units.filter(u => (gm || u.item.visible) && Math.hypot(u.center.x - p.x, u.center.y - p.y) <= u.size * dpi / 2)
  .sort((a, b) => a.size - b.size)[0];

function weaponFor(ctx: Ctx, unit: Unit, target: Unit): Action | null {
  const weapons = unit.actions.filter(a => a.kind === "attack" && a.group === "weapon"), feet = distance(unit.center, unit.size, target.center, target.size, ctx.field, ctx.rules.diagonal);
  const value = (a: Action) => { const c = check(ctx, unit, target, a); return c.blocked ? -1 : c.chance * c.damage; };
  const near = weapons.filter(a => (a.reach ?? 0) >= feet), pool = near.length ? near : weapons;
  return pool.map(a => ({ a, v: value(a) })).sort((x, y) => y.v - x.v)[0]?.a ?? null;
}

const turnBlock = (unit: Unit) => !gm && inCombat() && activeId && activeId !== unit.id ? "还没轮到你" : null;
const percent = (n: number) => `${Math.round(n * 100)}%`;

interface Plan { drawing: Drawing; target?: Target; /** Feet this plan walks. */ move?: number; run?: () => Promise<void> }

async function plan(at: Vec2, free: boolean): Promise<Plan> {
  const ctx = await context(), unit = ctx.units.find(u => u.id === chosen), dpi = ctx.field.dpi;
  if (!unit) return { drawing: {} };
  const label = (text: string, color: string, p: Vec2 = at) => ({ at: { x: p.x, y: p.y - dpi * 0.62 }, text, color });
  const roller = { id: me, hidden: !unit.item.visible || gm && isGlobalDarkRollEnabled() }, target = under(ctx.units, at, dpi);
  const wait = turnBlock(unit), level = aim?.level;

  const finish = async (work: (() => Promise<Outcome>), action: Action, target: Unit | null, now: Ctx = ctx, undo?: Undo) => {
    const outcome: Outcome = await cast(now, unit, target, action, level) ? await work() : { ops: [], hurt: [], entry: { gm: !unit.item.visible, kind: "note", text: `${unit.name} 的${action.name}被反制` } };
    const ops: Op[] = ctx.inCombat ? [{ kind: "turn", id: unit.id, patch: { ...costPatch(unit, action), ...(outcome.entry.kind === "attack" && { hide: false }) } }] : [];
    const slot = action.level ? slots(unit).find(s => s.level === (level ?? action.level)) : undefined;
    if (slot) ops.push({ kind: "slot", id: unit.id, level: slot.level, current: slot.current, max: slot.max });
    if (action.concentration && outcome.entry.kind !== "note") ops.push({ kind: "status", id: unit.id, add: ["专注"] });
    if (action.stock) void local(BC_AIM, { used: action.stock, name: action.name, unitId: unit.id });
    aim = null;
    await commit([...ops, ...outcome.ops], outcome.entry, undo && [undo]);
    await events.after(now, now.units.find(u => u.id === unit.id) ?? unit, outcome.hurt, outcome.entry.kind === "attack");
  };

  if (aim?.action.area) {
    const action = aim.action, reach = Math.max(action.range ?? 0, action.reach ?? 0), sphere = action.area!.shape === "sphere", point = sphere && !reach ? unit.center : at;
    const { polygon, hit } = victims(ctx, unit, action, point), feet = Math.hypot(point.x - unit.center.x, point.y - unit.center.y) / dpi * ctx.field.feet;
    const block = wait ?? spent(unit, action, ctx.inCombat) ?? (sphere && reach && feet > reach + ctx.field.feet / 2 ? `超出射程 ${reach} 尺` : null);
    const odds = hit.map(u => `${u.name} ${percent(saveChance(ctx, unit, u, action, point))}`).slice(0, 6);
    return {
      drawing: { area: polygon, rings: hit.map(u => ({ unit: u, color: u.side === unit.side ? GREEN : RED })), label: label(block ?? (odds.join(" · ") || "没有目标"), block ? RED : GOLD) },
      target: { name: hit.length === 1 ? hit[0].name : hit.length ? `${hit.length} 个目标` : "没有目标", text: block ?? odds.join(" · "), bad: !!block },
      ...(!block && { run: async () => finish(() => save(ctx, unit, hit, action, point, roller, level), action, null) }),
    };
  }

  const action = target && target.id !== unit.id ? aim?.action ?? (target.side !== unit.side && target.hp !== 0 ? weaponFor(ctx, unit, target) : null) : aim && target ? aim.action : null;
  if (target && action) {
    const c = action.kind === "attack" ? check(ctx, unit, target, action) : place(ctx, unit, target, action);
    const self = target.id === unit.id && action.kind !== "heal" ? "不能以自己为目标" : null, block = wait ?? spent(unit, action, ctx.inCombat) ?? self ?? c.blocked;
    const known = gm || !target.secret, walkText = c.route ? `先移动 ${Math.round(c.route.feet)} 尺` : "";
    const odds = "chance" in c ? [known ? `${percent(c.chance)} 命中` : "命中率未知", `${Math.round(c.feet)} 尺`, { adv: "优势", dis: "劣势", none: "" }[c.advantage], COVER_NAMES[c.cover]]
      : action.save ? [`${percent(saveChance(ctx, unit, target, action, unit.center))} 失败`] : [];
    const text = block ? `${action.name}：${block}` : [`${action.name}`, odds.filter(Boolean).join(" · "), walkText].filter(Boolean).join(" · ");
    return {
      ...(c.route && !block && { move: c.route.feet }),
      target: { name: target.name, image: target.image, ...(known && { hp: target.hp, maxHp: target.maxHp }), text: block ?? [...odds, walkText].filter(Boolean).join(" · "), bad: !!block },
      drawing: { path: c.route?.points, rings: [{ unit: target, color: block ? "#8a8078" : target.side === unit.side ? GREEN : RED }], label: label(text, block ? RED : GOLD, { x: target.center.x, y: target.center.y - (target.size - 1) * dpi / 2 }) },
      ...(!block && { run: async () => {
        let undo: Undo | undefined, actor = unit, now: Ctx = ctx, foe = target;
        if (c.route) {
          const w = await walk(unit, c.route, ctx);
          if (!w.done) return logWalk(w);
          undo = w.undo; actor = w.unit;
          now = { ...w.ctx, units: w.ctx.units.map(u => u.id === actor.id ? actor : u) };
          foe = now.units.find(u => u.id === target.id) ?? target;
        }
        await finish(() => action.kind === "attack" ? attack(now, actor, foe, action, roller, level)
          : action.kind === "save" ? save(now, actor, [foe], action, actor.center, roller, level) : heal(actor, foe, action, roller, level), action, foe, now, undo);
      } }),
    };
  }
  if (aim) return { drawing: { label: label(`${aim.action.name}：选择目标`, GOLD) } };
  if (target) return { drawing: target.id === unit.id ? {} : { label: label(target.name, GREEN) }, run: async () => { if (controls(target.item)) await OBR.player.select([target.id], true); } };

  const full = route(unit, at, ctx.units, ctx.field, ctx.rules);
  if (!full) return { drawing: { label: label("无法到达", RED) } };
  if (full.points.length < 2) return { drawing: {} };
  const left = free ? Infinity : movesLeft(unit, ctx), fits = full.feet <= left, part = fits ? full : within(ctx, unit, full, left);
  const danger = ctx.inCombat ? provoked(unit, part.points, ctx.units, ctx.field, ctx.rules) : [];
  const text = [wait ?? (ctx.inCombat ? `${Math.round(full.feet)}/${Math.round(left === Infinity ? speedOf(unit, ctx.rules) : left)} 尺` : `${Math.round(full.feet)} 尺`), danger.length && !wait ? `借机攻击：${danger.map(d => d.foe.name).join("、")}` : ""].filter(Boolean).join(" · ");
  return {
    drawing: { path: part.points, over: fits ? undefined : [part.points[part.points.length - 1], ...full.points.slice(part.points.length)], label: label(text, wait || !fits || danger.length ? RED : GOLD) },
    ...(!wait && { move: part.feet }),
    ...(!wait && part.feet > 0 && { run: async () => logWalk(await walk(unit, part, ctx)) }),
  };
}

/** Cells the chosen creature can still walk to this turn. */
async function reachNow(): Promise<Vec2[][]> {
  if (!inCombat() || !chosen || activeId !== chosen) return [];
  const key = `${version}:${chosen}`;
  if (reach.key !== key) {
    const ctx = await context(), unit = ctx.units.find(u => u.id === chosen);
    reach = { key, loops: unit ? reachable(unit, movesLeft(unit, ctx), ctx.units, ctx.field, ctx.rules) : [] };
  }
  return reach.loops;
}

async function preview() {
  if (previewing) return;
  previewing = true;
  try {
    while (pointer && toolOn && !busy) {
      const { at, free } = pointer, f = await (field?.load ?? readField()), half = f.dpi / 2;
      const key = [Math.floor(at.x / half), Math.floor(at.y / half), free, version, chosen, aim?.action.id, aim?.level, activeId].join();
      if (key === previewKey) break;
      previewKey = key;
      const { drawing, target: seen, move: feet = null } = await plan(at, free);
      if (!toolOn || busy) break;
      if (feet !== move || JSON.stringify(seen ?? null) !== JSON.stringify(target)) { target = seen ?? null; move = feet; publish(); }
      await draw({ ...drawing, ...(!free && !aim && { reach: await reachNow() }) }, f.dpi);
    }
  } catch (error) { console.warn("[battle] preview failed", error); }
  finally { previewing = false; }
}

async function act(work: () => Promise<void>) {
  if (busy) return waiting ? notify("正在等待反应") : undefined;
  busy = true;
  try { await work(); }
  catch (error) { console.warn("[battle] action failed", error); notify(error instanceof Error ? error.message : "操作失败"); }
  finally { busy = false; move = null; previewKey = ""; void erase(); publish(); }
}

async function use(command: Extract<Command, { kind: "aim" }>) {
  const { action, unitId, level } = command, ctx = await context(), unit = ctx.units.find(u => u.id === unitId);
  if (!unit || !controls(unit.item)) return;
  const block = turnBlock(unit) ?? spent(unit, action, ctx.inCombat), slot = action.level ? slots(unit).find(s => s.level === (level ?? action.level)) : undefined;
  if (block ?? (slot && !slot.current ? "法术位已用完" : null)) return notify(block ?? "法术位已用完");
  chosen = unitId;
  if (action.kind === "flag" || action.kind === "note") return act(async () => {
    const patch = ctx.inCombat ? costPatch(unit, action) : {}, ops: Op[] = [{ kind: "turn", id: unit.id, patch: { ...patch, ...(action.flag && { [action.flag]: true }) } }];
    if (slot) ops.push({ kind: "slot", id: unit.id, level: slot.level, current: slot.current, max: slot.max });
    if (action.flag === "hide") return commit(ops, (await stealth(unit, { id: me, hidden: true })).entry);
    const works = await cast(ctx, unit, null, action, level);
    if (action.stock) void local(BC_AIM, { used: action.stock, name: action.name, unitId: unit.id });
    if (works && action.concentration) ops.push({ kind: "status", id: unit.id, add: ["专注"] });
    await commit(ops, { gm: !unit.item.visible, kind: "note", text: works ? `${unit.name} 使用 ${action.name}` : `${unit.name} 的${action.name}被反制` });
  });
  aim = aim?.action.id === action.id && aim.level === level ? null : { unitId, action, level };
  previewKey = ""; target = null;
  if (aim && !toolOn) await OBR.tool.activateTool(TOOL);
  publish();
  void preview();
}

type Roll = Extract<Command, { kind: "check" | "call" }>;
async function rollCheck(ctx: Ctx, unit: Unit, check: Check, c: Pick<Roll, "advantage" | "bonus" | "dc" | "secret">): Promise<boolean | null> {
  const r = await tryCheck(ctx, unit, check, c.advantage, c.bonus, { id: me, hidden: c.secret || !unit.item.visible }), passed = c.dc === null ? null : r.fail ? false : r.total >= c.dc;
  await commit([], { gm: c.secret || !unit.item.visible, kind: "roll", text: `${unit.name} ${check.name}${check.kind === "save" ? "" : "检定"} ${r.fail ? "自动失败" : r.total}${passed === null ? "" : passed ? "，成功" : "，失败"}`, detail: [r.text, c.dc === null ? "" : `DC ${c.dc}`].filter(Boolean).join(" · ") });
  return passed;
}
async function checks(c: Roll) {
  const check = CHECKS.find(k => k.id === c.check), ctx = await context();
  if (!check) return;
  const units = ctx.units.filter(u => c.ids.includes(u.id) && controls(u.item));
  if (c.kind === "check") { await Promise.all(units.map(u => rollCheck(ctx, u, check, c))); return; }
  if (!gm) return;
  const results = await Promise.all(units.map(async unit => {
    if (events.responder(unit) !== "gm") {
      const bonus = bonusOf(unit, check), answer = await events.question(unit, `主持人要求${check.name}${check.kind === "save" ? "" : "检定"}${{ adv: "，具有优势", dis: "，具有劣势", none: "" }[c.advantage]}`, [{ id: "roll", name: "掷骰", note: `${bonus < 0 ? "" : "+"}${bonus}` }], "放弃");
      if (!answer) { await commit([], { gm: c.secret, kind: "roll", text: `${unit.name} 没有进行${check.name}${check.kind === "save" ? "" : "检定"}` }); return false; }
    }
    return rollCheck(ctx, unit, check, c);
  }));
  if (c.dc !== null && results.length > 1) await commit([], { gm: c.secret, kind: "roll", text: `${check.name}：${results.filter(Boolean).length}/${results.length} 成功` });
}

async function rewind(ids: string[]) {
  if (!gm) return;
  const wanted = new Set(ids), rows = compose([...await readCloud().catch(() => []), ...readLocal()]).filter(r => wanted.has(r.entry.id) && !r.undone && r.state).reverse();
  await act(async () => {
    for (const { entry: e, state } of rows) {
      for (const u of state!.undo!) { if (u.position) placed.set(u.id, u.position); hpSeen.delete(u.id); }
      await revert(state!.undo!);
      await append(entry({ gm: false, kind: "undo", text: "", of: e.id }));
    }
  });
}

function command(c: Command) {
  if (c.kind === "aim") void use(c);
  if (c.kind === "cancel") { aim = null; previewKey = ""; publish(); void preview(); }
  if (c.kind === "tip") void showTip(c.tip);
  if (c.kind === "size") resize(c);
  if (c.kind === "tool") void OBR.tool.activateTool(toolOn ? SELECT_TOOL : TOOL);
  if (c.kind === "end-turn" && activeId && controls(itemOf(activeId))) void OBR.broadcast.sendMessage(BROADCAST_END_TURN_REQUEST, { activeId }, { destination: "ALL" });
  if (c.kind === "answer") void OBR.broadcast.sendMessage(BC_ANSWER, { id: c.id, option: c.option }, { destination: "ALL" });
  if (c.kind === "hurt" && gm) void hurt(c.name, c.rows).catch(error => { console.warn("[battle] damage failed", error); notify("伤害没有写入场景"); });
  if (c.kind === "turn" && controls(itemOf(c.unitId))) void OBR.scene.items.updateItems([c.unitId], ([d]) => { if (d) d.metadata[TURN_KEY] = { moved: 0, ...d.metadata[TURN_KEY] as object, ...c.patch }; });
  if (c.kind === "undo") void rewind(c.ids);
  if (c.kind === "say") void commit([], { gm: c.gm, kind: "note", text: c.text });
  if (c.kind === "note") void commit([], { gm: !!c.gm, kind: c.as, text: c.text });
  if (c.kind === "check" || c.kind === "call") void checks(c).catch(error => { console.warn("[battle] check failed", error); notify(error instanceof Error ? error.message : "检定失败"); });
  if (c.kind === "grant" && gm) void commit(c.ops, { gm: c.ops.length > 0 && c.ops.every(o => !itemOf(o.id)?.visible), kind: c.as, text: c.text });
  if (c.kind === "panel") {
    if (c.panel === "rules") void OBR.modal.open({ id: `${BATTLE}/rules`, url: assetUrl("battle-rules.html"), width: 620, height: 640 });
    else { wanted[c.panel] = !wanted[c.panel]; void syncPanels(); }
  }
}

async function turnChanged(before: string | null, now: string | null) {
  const ctx = await context(), unit = ctx.units.find(u => u.id === now), last = ctx.units.find(u => u.id === before);
  const run = (on: "turn.start" | "turn.end", self: Unit): Op[] => ctx.rules.fire(on, { self: facts(self) }).flatMap((e): Op[] => {
    if (e.op === "damage") return [{ kind: "damage", id: self.id, amount: Math.max(0, roll(e.value!).total) }];
    if (e.op === "heal") return [{ kind: "heal", id: self.id, amount: Math.max(0, roll(e.value!).total) }];
    if (e.op === "addStatus") return [{ kind: "status", id: self.id, add: [e.value!], rounds: e.rounds }];
    return e.op === "removeStatus" ? [{ kind: "status", id: self.id, remove: [e.value!] }] : [];
  });
  const ops = last && itemOf(last.id) ? run("turn.end", last) : [];
  const zoned = async (self: Unit, on: "turn.start" | "turn.end") => {
    for (const z of zones()) if (z.hazard && armed(z, self, on) && inZone(z, self.item.position)) await springZone(z.id, self.id);
    await ctx.moment({ on, source: self, target: self, text: `${self.name} 的回合${on === "turn.end" ? "结束" : "开始"}`, scope: {} });
  };
  if (last && itemOf(last.id)) await zoned(last, "turn.end");
  if (!unit) { if (ops.length) await apply({ ops, entry: entry({ gm: true, kind: "turn", text: "回合结束" }) }); return; }
  const fresh = { moved: 0, action: false, bonus: false, reaction: false, attacks: 0, dash: false, dodge: false, disengage: false };
  await apply({ ops: [...ops, { kind: "turn", id: unit.id, patch: fresh }, { kind: "tick", id: unit.id }, ...run("turn.start", unit)], entry: entry({ gm: !unit.item.visible || !!getInitiativeData(unit.item)?.invisible, kind: "turn", text: `${unit.name} 的回合` }) });
  await zoned(unit, "turn.start");
}

/** A token dragged by hand on its own turn still provokes. */
async function dragged(id: string, from: Vec2, to: Vec2) {
  const ctx = await context(), unit = ctx.units.find(u => u.id === id);
  if (!unit) return;
  const cells = Math.max(1, Math.round(Math.hypot(to.x - from.x, to.y - from.y) / ctx.field.dpi)), shift = { x: unit.center.x - to.x, y: unit.center.y - to.y };
  const points = Array.from({ length: cells + 1 }, (_, i) => ({ x: from.x + (to.x - from.x) * i / cells + shift.x, y: from.y + (to.y - from.y) * i / cells + shift.y }));
  for (const { foe, at } of provoked(unit, points, ctx.units, ctx.field, ctx.rules)) {
    const there = { ...unit, center: points[at] };
    await { ...ctx, units: ctx.units.map(u => u.id === id ? there : u) }.moment({ on: "move.leave", source: there, target: there, only: [foe.id], text: `${unit.name} 离开 ${foe.name} 的触及范围`, scope: {} });
  }
}

function observe(next: Item[]) {
  items = next;
  version++;
  const active = inCombat() ? next.find(i => getInitiativeData(i)?.active)?.id ?? null : null, before = activeId;
  activeId = active;
  const record = recorder();
  for (const item of next) {
    if (!isUnit(item)) continue;
    const hp = bubblesFromItem(item).health, old = hpSeen.get(item.id), at = placed.get(item.id);
    if (typeof hp === "number") {
      hpSeen.set(item.id, hp);
      const open = !!item.metadata[CC_BIND_KEY] || party.some(p => p.role === "PLAYER" && p.id === item.createdUserId);
      if (record && old !== undefined && old !== hp) void append(entry({ gm: !item.visible || !!bubblesFromItem(item).hide || !open, kind: "hp", text: `${item.name} 生命 ${old} → ${hp}` }));
    }
    const steps = (item.metadata[TURN_KEY] as any)?.moved ?? 0, byHand = steps === (walked.get(item.id) ?? 0);
    walked.set(item.id, steps);
    placed.set(item.id, item.position);
    if (record && at && byHand && inCombat() && !moving.has(item.id) && Math.hypot(at.x - item.position.x, at.y - item.position.y) > 40) {
      void append(entry({ gm: !item.visible, kind: "move", text: `${item.name} 被拖动` }), [{ id: item.id, metadata: {}, position: at }]);
      if (item.id === active) void dragged(item.id, at, item.position).catch(error => console.warn("[battle] drag reactions failed", error));
    }
  }
  if (active !== before) {
    if (record) void turnChanged(before, active).catch(error => console.warn("[battle] turn change failed", error));
    if (controls(itemOf(active))) return choose(active);
  }
  choose();
  if (toolOn) void preview();
}

type PanelName = "bar" | "bag" | "log" | "damage" | "check" | "spells" | "master" | "ask";
const NAMES: PanelName[] = ["bar", "bag", "log", "damage", "check", "spells", "master", "ask"], SIDE: PanelName[] = ["log", "check", "damage", "master"];
const wanted: Record<Exclude<PanelName, "bar" | "ask">, boolean> = { bag: false, log: false, damage: false, check: false, spells: false, master: false }, open = new Map<PanelName, string>();
let viewport: [number, number] = [1280, 720], syncing = false, again = false;

interface Box { left: number; top: number; width: number; height: number }
function box(name: PanelName): Box {
  const [vw, vh] = viewport, phone = vw < PHONE, off = getPanelOffset(PANELS[name].panel), bar = barHeight(vw);
  const width = Math.min({ bar: phone ? vw : getPanelSize(PANEL_IDS.battleBar)?.width ?? BAR_W, bag: 880, spells: 640, log: 360, damage: 380, check: 380, master: 400, ask: 400 }[name], vw - (phone ? 0 : 24)), height = name === "bar" ? bar : Math.min({ bag: 540, spells: 540, log: 460, damage: 520, check: 540, master: 560, ask: 118 + 40 * (asks[0]?.options.length ?? 1) }[name], vh - bar - 24);
  const above = vh - bar - height - (phone ? 6 : 18), middle = (vw - width) / 2, left = phone ? 0 : 64;
  // 侧面板从左往右依次排开，放不下时叠在最左
  const beside = SIDE.slice(0, SIDE.indexOf(name)).filter(n => wanted[n as keyof typeof wanted]).reduce((x, n) => x + ({ log: 360, check: 380, damage: 380 } as Record<string, number>)[n] + 8, left), side = { left: beside + width > vw ? left : beside, top: Math.max(8, above) };
  const at = { bar: { left: middle, top: vh - height - (phone ? 0 : 8) }, bag: { left: middle, top: Math.max(8, above) }, spells: { left: middle, top: Math.max(8, above) }, log: side, damage: side, check: side, master: side, ask: { left: middle, top: above - (phone ? 4 : 12) } }[name];
  return { width, height, left: Math.max(0, Math.min(at.left + off.dx, vw - width)), top: Math.max(0, Math.min(at.top + off.dy, vh - height)) };
}
function resize({ width, rows }: { width?: number; rows?: number }) {
  if (rows) saveRows(rows);
  if (width) {
    const before = box("bar"), off = getPanelOffset(PANEL_IDS.battleBar);
    setPanelSize(PANEL_IDS.battleBar, { width, height: before.height });
    setPanelOffset(PANEL_IDS.battleBar, { dx: off.dx + before.left - box("bar").left, dy: off.dy });
    // 拖动时页面已经改过宽度，避免重开弹层
    if (open.has("bar")) open.set("bar", JSON.stringify(box("bar")));
  }
  void syncPanels();
}

const TIP = `${BATTLE}/tip`, TIP_H = 340;
let tipOpen = false, tipWork = Promise.resolve();
function showTip(next: Tip | null) {
  tip = next;
  void local(BC_TIP, tip);
  tipWork = tipWork.then(async () => {
    if (!!tip === tipOpen) return;
    if (!tip) { tipOpen = false; await OBR.popover.close(TIP); return; }
    const bar = box("bar"), below = bar.top < 200, height = Math.min(TIP_H, below ? viewport[1] - bar.top - bar.height - 4 : bar.top - 4);
    tipOpen = true;
    await OBR.popover.open({
      id: TIP, url: assetUrl(`battle-tip.html${below ? "?below" : ""}`), width: bar.width, height, anchorReference: "POSITION", anchorPosition: { left: bar.left, top: below ? bar.top + bar.height + 4 : bar.top - height - 4 },
      anchorOrigin: { horizontal: "LEFT", vertical: "TOP" }, transformOrigin: { horizontal: "LEFT", vertical: "TOP" }, hidePaper: true, disableClickAway: true, marginThreshold: 0,
    });
  }).catch(error => console.warn("[battle] tip failed", error));
  return tipWork;
}
const PANELS: Record<PanelName, { page: string; panel: string }> = {
  bar: { page: "battle-bar.html", panel: PANEL_IDS.battleBar }, bag: { page: "battle-bag.html", panel: PANEL_IDS.battleBag }, log: { page: "battle-log.html", panel: PANEL_IDS.battleLog },
  damage: { page: "battle-damage.html", panel: PANEL_IDS.battleDamage }, ask: { page: "battle-ask.html", panel: PANEL_IDS.battleAsk },
  check: { page: "battle-check.html", panel: PANEL_IDS.battleCheck }, spells: { page: "battle-spells.html", panel: PANEL_IDS.battleSpells }, master: { page: "battle-master.html", panel: PANEL_IDS.battleMaster },
};

async function syncPanels() {
  again = true;
  if (syncing) return;
  syncing = true;
  try {
    while (again) {
      again = false;
      viewport = await Promise.all([OBR.viewport.getWidth(), OBR.viewport.getHeight()]);
      for (const name of NAMES) {
        const want = alive && ready && (name === "bar" ? !!chosen : name === "ask" ? asks.length > 0 : wanted[name]), b = box(name), key = want ? JSON.stringify(b) : "", id = `${BATTLE}/${name}`;
        if ((open.get(name) ?? "") === key) continue;
        if (name === "bar" && tip) void showTip(null);
        if (open.has(name)) await OBR.popover.close(id);
        open.delete(name);
        if (want) {
          await OBR.popover.open({
            id, url: assetUrl(PANELS[name].page), width: b.width, height: b.height, anchorReference: "POSITION", anchorPosition: { left: b.left, top: b.top },
            anchorOrigin: { horizontal: "LEFT", vertical: "TOP" }, transformOrigin: { horizontal: "LEFT", vertical: "TOP" }, hidePaper: true, disableClickAway: true, marginThreshold: 0,
          });
          open.set(name, key);
        }
        setPanelOpen(PANELS[name].panel, want);
      }
    }
  } catch (error) { console.warn("[battle] panel failed", error); }
  finally { syncing = false; }
}

async function enter(isReady: boolean) {
  ready = isReady;
  aim = null; asks = []; noticed.clear(); hpSeen.clear(); walked.clear(); placed.clear(); cache = null; field = null; previewKey = "";
  if (!isReady) { items = []; metadata = {}; activeId = null; chosen = null; publish(); return; }
  const [rows, meta] = await Promise.all([OBR.scene.items.getItems(), OBR.scene.getMetadata()]);
  metadata = meta;
  activeId = inCombat() ? rows.find(i => getInitiativeData(i)?.active)?.id ?? null : null;
  if (gm) await carryRules(meta);
  observe(rows);
}

export async function setupBattle(): Promise<void> {
  alive = true;
  const [id, role, conn, players, sel, isReady] = await Promise.all([OBR.player.getId(), OBR.player.getRole(), OBR.player.getConnectionId(), OBR.party.getPlayers(), OBR.player.getSelection(), OBR.scene.isReady()]);
  me = id; gm = role === "GM"; connection = conn; party = players; selection = sel ?? [];
  await OBR.tool.create({ id: TOOL, icons: [{ icon: assetUrl("battle-icon.svg"), label: "战斗" }], shortcut: "Y", defaultMode: MODE });
  await OBR.tool.createMode({
    id: MODE, icons: [{ icon: assetUrl("battle-icon.svg"), label: "移动与攻击", filter: { activeTools: [TOOL] } }], cursors: [{ cursor: "crosshair" }],
    onToolMove: (_, e) => { pointer = { at: e.pointerPosition, free: e.altKey && gm }; void preview(); },
    onToolClick: (_, e) => { const at = e.pointerPosition, free = e.altKey && gm; void act(async () => { await (await plan(at, free)).run?.(); }); return false; },
    onKeyDown: (_, e) => { if (e.key === "Escape") aim ? command({ kind: "cancel" }) : void OBR.tool.activateTool(SELECT_TOOL); },
    onActivate: () => { toolOn = true; publish(); },
    onDeactivate: () => { toolOn = false; aim = null; move = null; pointer = null; previewKey = ""; void erase(); publish(); },
  });
  for (const name of NAMES) registerPanelBbox(PANELS[name].panel as any, async () => open.has(name) ? box(name) : null);
  const place = () => void syncPanels();
  unsubs = [
    OBR.scene.onReadyChange(r => void enter(r)),
    OBR.scene.items.onChange(rows => { if (ready) observe(rows); }),
    OBR.scene.onMetadataChange(meta => {
      const was = metadata;
      metadata = meta; version++;
      if (JSON.stringify(was[RULES_KEY]) !== JSON.stringify(meta[RULES_KEY])) { if (gm) keepRules(meta); }
      const now = meta[COMBAT_STATE_KEY] as any, old = was[COMBAT_STATE_KEY];
      if (recorder() && !!now?.inCombat !== !!old?.inCombat) void append(entry({ gm: false, kind: "turn", text: now?.inCombat ? "战斗开始" : "战斗结束" }));
      else if (recorder() && now?.inCombat && now.round !== old?.round) void append(entry({ gm: false, kind: "turn", text: `第 ${now.round} 轮` }));
      observe(items);
    }),
    OBR.player.onChange(p => {
      gm = p.role === "GM";
      const next = p.selection ?? [];
      if (next.join() === selection.join()) return;
      selection = next;
      if (next.length === 1) choose(next[0]);
    }),
    OBR.party.onChange(p => { party = p; }),
    OBR.broadcast.onMessage(BC_COMMAND, e => command(e.data as Command)),
    OBR.broadcast.onMessage(BC_STATE_QUERY, () => { publish(true); if (tip) void local(BC_TIP, tip); }),
    OBR.broadcast.onMessage(BC_COMMIT, e => { if (recorder()) void apply(e.data as Commit); }),
    OBR.broadcast.onMessage(BC_LOG, e => saveLocal([e.data as LogEntry])),
    OBR.broadcast.onMessage(BC_ASK, e => {
      const ask = e.data as Ask;
      if (ask.to !== me && !(ask.to === "gm" && gm)) return;
      asks = [...asks, { ...ask, until: Date.now() + ASK_MS }];
      publish();
      setTimeout(() => { asks = asks.filter(a => a.id !== ask.id); publish(); }, ASK_MS);
    }),
    OBR.broadcast.onMessage(BC_ANSWER, e => { const { id } = e.data as { id: string }; asks = asks.filter(a => a.id !== id); publish(); }),
    OBR.broadcast.onMessage(BROADCAST_DICE_ROLL, e => {
      const r = e.data as DiceRollPayload;
      if (!recorder() || !r?.rollId || r.rollId.startsWith("battle-")) return;
      void append(entry({ gm: !!r.hidden || !!r.visibility && r.visibility !== "all", kind: "roll", text: `${r.rollerName} 投出 ${r.total}${r.label ? `（${r.label}）` : ""}`, detail: r.expression }));
    }),
    OBR.broadcast.onMessage(BC_CARD_UPDATED, e => { const card = (e.data as any)?.cardId; if (card) void loadCard(card, true).catch(() => {}); version++; publish(); }),
    onViewportResize(place),
    OBR.broadcast.onMessage(BC_PANEL_DRAG_END, place),
    OBR.broadcast.onMessage(BC_PANEL_RESET, place),
  ];
  if (isReady) await enter(true);
}

export async function teardownBattle(): Promise<void> {
  alive = false;
  for (const u of unsubs.splice(0)) u();
  aim = null; chosen = null; toolOn = false;
  await erase();
  await syncPanels();
  await OBR.tool.removeMode(MODE);
  await OBR.tool.remove(TOOL);
}
