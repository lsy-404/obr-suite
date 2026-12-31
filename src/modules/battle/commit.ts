import OBR, { type Item } from "@owlbear-rodeo/sdk";
import { BUBBLES_META_KEY, EXTERNAL_BUBBLES_META_KEY } from "../../utils/statEdit";
import { bubblesFromItem } from "../hpBar/target";
import { RESOURCES_KEY, type Resource } from "../resourceTracker/types";
import { STATUS_BUFFS_KEY, STATUS_BUFF_ROUNDS_KEY } from "../statusTracker/types";
import { slotResource, statusId, type World } from "./unit";
import type { Rules } from "./rules";
import { TURN_KEY, type Op, type Undo, type Unit } from "./types";

const KEYS = [BUBBLES_META_KEY, EXTERNAL_BUBBLES_META_KEY, STATUS_BUFFS_KEY, STATUS_BUFF_ROUNDS_KEY, TURN_KEY, RESOURCES_KEY];
const copy = <T>(v: T): T => v === undefined ? v : JSON.parse(JSON.stringify(v));

function setHp(item: Item, unit: Unit, hp: number, temp: number) {
  const patch = { health: hp, "temporary health": temp }, external = item.metadata[EXTERNAL_BUBBLES_META_KEY];
  item.metadata[BUBBLES_META_KEY] = { "max health": unit.maxHp, "armor class": unit.ac, ...bubblesFromItem(item), ...patch };
  if (external && typeof external === "object") item.metadata[EXTERNAL_BUBBLES_META_KEY] = { ...external, ...patch };
}

function apply(item: Item, op: Op, unit: Unit, world: World, rules: Rules) {
  const meta = item.metadata as Record<string, any>;
  if (op.kind === "turn") meta[TURN_KEY] = { moved: 0, ...meta[TURN_KEY], ...op.patch };
  if (op.kind === "damage" || op.kind === "heal") {
    const stats = bubblesFromItem(item), hp = stats.health ?? unit.hp, temp = stats["temporary health"] ?? 0;
    if (hp === null) return;
    const soaked = op.kind === "damage" ? Math.min(temp, op.amount) : 0;
    setHp(item, unit, op.kind === "damage" ? Math.max(0, hp - op.amount + soaked) : Math.min(unit.maxHp || hp + op.amount, hp + op.amount), temp - soaked);
    const focus = statusId("专注", world, rules);
    if (op.kind === "damage" && hp - op.amount + soaked <= 0 && Array.isArray(meta[STATUS_BUFFS_KEY])) meta[STATUS_BUFFS_KEY] = meta[STATUS_BUFFS_KEY].filter((id: string) => id !== focus);
  }
  if (op.kind === "temp") {
    const hp = bubblesFromItem(item).health ?? unit.hp;
    if (hp !== null) setHp(item, unit, hp, op.amount);
  }
  if (op.kind === "status") {
    const drop = new Set((op.remove ?? []).map(s => statusId(s, world, rules))), add = (op.add ?? []).map(s => statusId(s, world, rules));
    const now: string[] = Array.isArray(meta[STATUS_BUFFS_KEY]) ? meta[STATUS_BUFFS_KEY] : [];
    meta[STATUS_BUFFS_KEY] = [...new Set([...now.filter(id => !drop.has(id)), ...add])];
    const rounds = Object.fromEntries(Object.entries(meta[STATUS_BUFF_ROUNDS_KEY] ?? {}).filter(([id]) => !drop.has(id)));
    if (op.rounds) for (const id of add) rounds[id] = op.rounds;
    meta[STATUS_BUFF_ROUNDS_KEY] = rounds;
  }
  if (op.kind === "tick") {
    const left = Object.entries(meta[STATUS_BUFF_ROUNDS_KEY] ?? {}).map(([id, n]) => [id, Number(n) - 1] as const), over = new Set(left.filter(([, n]) => n <= 0).map(([id]) => id));
    if (!left.length) return;
    meta[STATUS_BUFF_ROUNDS_KEY] = Object.fromEntries(left.filter(([id]) => !over.has(id)));
    meta[STATUS_BUFFS_KEY] = (Array.isArray(meta[STATUS_BUFFS_KEY]) ? meta[STATUS_BUFFS_KEY] : []).filter((id: string) => !over.has(id));
  }
  if (op.kind === "slot") {
    const rows: Resource[] = Array.isArray(meta[RESOURCES_KEY]) ? [...meta[RESOURCES_KEY]] : [], held = slotResource(rows, op.level);
    if (held) meta[RESOURCES_KEY] = rows.map(r => r === held ? { ...r, current: Math.max(0, r.current - 1) } : r);
    else meta[RESOURCES_KEY] = [...rows, { id: `spell-slot:${op.level}`, name: `${op.level}环法术位`, type: "count", current: Math.max(0, op.current - 1), max: op.max, icon: "gem" }];
  }
}

/** Applies every operation in one write and returns what it replaced. */
export async function applyOps(ops: Op[], units: Unit[], world: World, rules: Rules, seen: Map<string, number>): Promise<{ undo: Undo[]; hp: Map<string, number> }> {
  const known = new Map(units.map(u => [u.id, u])), ids = [...new Set(ops.map(o => o.id))].filter(id => known.has(id));
  const undo: Undo[] = [], hp = new Map<string, number>();
  if (!ids.length) return { undo, hp };
  await OBR.scene.items.updateItems(ids, drafts => {
    undo.length = 0;
    for (const item of drafts) {
      const unit = known.get(item.id)!, before = Object.fromEntries(KEYS.map(k => [k, copy(item.metadata[k])]));
      for (const op of ops) if (op.id === item.id) apply(item, op, unit, world, rules);
      const changed = KEYS.filter(k => JSON.stringify(before[k]) !== JSON.stringify(item.metadata[k]));
      if (changed.length) undo.push({ id: item.id, metadata: Object.fromEntries(changed.map(k => [k, before[k] ?? null])) });
      const now = bubblesFromItem(item).health;
      if (typeof now === "number") { hp.set(item.id, now); seen.set(item.id, now); }
    }
  });
  return { undo, hp };
}

export async function revert(undo: Undo[]): Promise<void> {
  const rows = new Map(undo.map(u => [u.id, u]));
  await OBR.scene.items.updateItems([...rows.keys()], drafts => {
    for (const item of drafts) {
      const row = rows.get(item.id)!;
      for (const [k, v] of Object.entries(row.metadata)) if (v === null) delete item.metadata[k]; else item.metadata[k] = v;
      if (row.position) item.position = row.position;
    }
  });
}
