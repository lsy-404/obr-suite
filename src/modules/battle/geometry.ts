import OBR, { type Item } from "@owlbear-rodeo/sdk";
import { cellOf, findPath, lineCrossesWalls, wallsToSegments, type Vec2, type WallSegment } from "../follow/pathfinding";
import { readZone, TRICKSTER_KEY } from "../trickster/types";
import type { Area, Unit } from "./types";
import type { Rules } from "./rules";

export interface Field { dpi: number; feet: number; move: WallSegment[]; sight: WallSegment[]; rough: { center: Vec2; radius: number }[] }

export async function readField(): Promise<Field> {
  const [role, zones, dpi, scale, local] = await Promise.all([OBR.player.getRole(), OBR.scene.items.getItems(i => !!i.metadata[TRICKSTER_KEY]), OBR.scene.grid.getDpi(), OBR.scene.grid.getScale(), OBR.scene.local.getItems(i => i.type === "WALL")]);
  const { multiplier, unit } = scale.parsed;
  const blocking = (local as (Item & { blocking?: boolean })[]).filter(w => w.blocking !== false);
  return {
    rough: zones.flatMap(i => { const z = readZone(i); return z?.rough && (role === "GM" || i.visible) ? [{ center: i.position, radius: z.radius }] : []; }),
    dpi, feet: /^m/i.test(unit) ? multiplier / 0.3 : multiplier || 5,
    move: wallsToSegments(blocking), sight: wallsToSegments(blocking.filter(w => w.visible)),
  };
}

/** Footprint and centre of an image token, independent of its grid anchor. */
export function footprint(item: any, dpi: number): { size: number; center: Vec2 } {
  const w = item.image?.width ?? dpi, h = item.image?.height ?? dpi, d = item.grid?.dpi || w;
  const sx = Math.abs(item.scale?.x ?? 1), sy = Math.abs(item.scale?.y ?? 1);
  const ox = (w / 2 - (item.grid?.offset?.x ?? w / 2)) / d * dpi * sx, oy = (h / 2 - (item.grid?.offset?.y ?? h / 2)) / d * dpi * sy;
  const r = (item.rotation ?? 0) * Math.PI / 180;
  return {
    size: Math.max(1, Math.round(Math.max(w * sx, h * sy) / d)),
    center: { x: item.position.x + ox * Math.cos(r) - oy * Math.sin(r), y: item.position.y + ox * Math.sin(r) + oy * Math.cos(r) },
  };
}

const steps = (dx: number, dy: number, diagonal: Rules["diagonal"]) =>
  Math.max(dx, dy) + (diagonal === "5-10-5" ? Math.floor(Math.min(dx, dy) / 2) : 0);

/** Feet between the nearest cells of two footprints; adjacent footprints are one cell apart. */
export function distance(a: Vec2, aSize: number, b: Vec2, bSize: number, field: Field, diagonal: Rules["diagonal"]): number {
  const gap = (d: number) => Math.max(0, Math.round(Math.abs(d) / field.dpi - (aSize + bSize) / 2 + 1));
  return steps(gap(a.x - b.x), gap(a.y - b.y), diagonal) * field.feet;
}

const corners = (c: Vec2, size: number, dpi: number): Vec2[] => {
  const r = size * dpi * 0.42;
  return [{ x: c.x - r, y: c.y - r }, { x: c.x + r, y: c.y - r }, { x: c.x + r, y: c.y + r }, { x: c.x - r, y: c.y + r }];
};

export type Cover = "none" | "half" | "three" | "total";
/** Best corner of the origin against the four corners of the target. */
export function cover(from: Vec2, fromSize: number, to: Vec2, toSize: number, field: Field): Cover {
  const targets = corners(to, toSize, field.dpi);
  let open = 0;
  for (const c of [from, ...corners(from, fromSize, field.dpi)]) {
    if (c !== from && lineCrossesWalls(from, c, field.sight)) continue;
    open = Math.max(open, targets.filter(t => !lineCrossesWalls(c, t, field.sight)).length);
    if (open === 4) return "none";
  }
  return open >= 2 ? "half" : open ? "three" : "total";
}

export interface Route { points: Vec2[]; feet: number }

const lattice = (unit: Unit, dpi: number): Vec2 => ({ x: unit.center.x % dpi, y: unit.center.y % dpi });

export function snap(unit: Unit, point: Vec2, field: Field): Vec2 {
  const origin = lattice(unit, field.dpi), c = cellOf(point, field.dpi, origin);
  return { x: origin.x + c.cx * field.dpi, y: origin.y + c.cy * field.dpi };
}

function cells(unit: Unit, other: Unit, field: Field): string[] {
  const origin = lattice(unit, field.dpi), reach = (unit.size + other.size) / 2 - 0.05, out: string[] = [];
  const at = { x: (other.center.x - origin.x) / field.dpi, y: (other.center.y - origin.y) / field.dpi };
  for (let x = Math.ceil(at.x - reach); x <= at.x + reach; x++) for (let y = Math.ceil(at.y - reach); y <= at.y + reach; y++) out.push(`${x},${y}`);
  return out;
}

export function route(unit: Unit, goal: Vec2, units: Unit[], field: Field, rules: Rules): Route | null {
  const origin = lattice(unit, field.dpi), others = units.filter(u => u.id !== unit.id && u.hp !== 0);
  const target = cellOf(goal, field.dpi, origin), key = `${target.cx},${target.cy}`;
  if (others.some(u => cells(unit, u, field).includes(key))) return null;
  const occupied = new Set(others.filter(u => u.side !== unit.side).flatMap(u => cells(unit, u, field)));
  const end = { x: origin.x + target.cx * field.dpi, y: origin.y + target.cy * field.dpi };
  if (unit.size > 1 && corners(end, unit.size, field.dpi).some(c => lineCrossesWalls(end, c, field.move))) return null;
  const points = findPath(unit.center, end, field.move, field.dpi, unit.size > 1 ? unit.size * field.dpi * 0.42 : 0, 4000, {
    origin, occupied, diagonal: rules.diagonal === "5" ? 1.001 : 1.5, everyCell: true,
  });
  return points && { points, feet: measure(points, field, rules) };
}

export function measure(points: Vec2[], field: Field, rules: Rules): number {
  let cells = 0, diagonals = 0;
  for (let i = 1; i < points.length; i++) {
    const dx = Math.round(Math.abs(points[i].x - points[i - 1].x) / field.dpi), dy = Math.round(Math.abs(points[i].y - points[i - 1].y) / field.dpi);
    const step = Math.max(dx, dy) + (dx && dy && rules.diagonal === "5-10-5" && ++diagonals % 2 === 0 ? 1 : 0), p = points[i];
    cells += field.rough.some(r => Math.hypot(r.center.x - p.x, r.center.y - p.y) <= r.radius) ? step * 2 : step;
  }
  return cells * field.feet;
}

/** Outlines of every cell the unit can still reach. */
export function reachable(unit: Unit, feet: number, units: Unit[], field: Field, rules: Rules): Vec2[][] {
  const { dpi } = field, span = Math.min(24, Math.floor(feet / field.feet)), others = units.filter(u => u.id !== unit.id && u.hp !== 0), start = snap(unit, unit.center, field);
  if (span < 1) return [];
  const origin = lattice(unit, dpi), base = cellOf(start, dpi, origin), name = (x: number, y: number) => `${x},${y}`;
  const blocked = new Set(others.filter(u => u.side !== unit.side).flatMap(u => cells(unit, u, field))), taken = new Set(others.flatMap(u => cells(unit, u, field)));
  const at = (x: number, y: number) => ({ x: origin.x + x * dpi, y: origin.y + y * dpi }), rough = (p: Vec2) => field.rough.some(r => Math.hypot(r.center.x - p.x, r.center.y - p.y) <= r.radius);
  const best = new Map([[`${name(base.cx, base.cy)},0`, 0]]), rings: [number, number, number][][] = [[[base.cx, base.cy, 0]]], found = new Set([name(base.cx, base.cy)]);
  for (let cost = 0; cost <= span; cost++) for (const [x, y, odd] of rings[cost] ?? []) {
    if (best.get(`${name(x, y)},${odd}`) !== cost) continue;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      if (!dx && !dy || blocked.has(name(x + dx, y + dy))) continue;
      const diagonal = !!dx && !!dy && rules.diagonal === "5-10-5", to = at(x + dx, y + dy), step = (1 + (diagonal && odd ? 1 : 0)) * (rough(to) ? 2 : 1), next = cost + step, flip = diagonal ? 1 - odd : odd, key = `${name(x + dx, y + dy)},${flip}`;
      if (next > span || (best.get(key) ?? Infinity) <= next || lineCrossesWalls(at(x, y), to, field.move) || unit.size > 1 && corners(to, unit.size, dpi).some(c => lineCrossesWalls(to, c, field.move))) continue;
      best.set(key, next); found.add(name(x + dx, y + dy));
      (rings[next] ??= []).push([x + dx, y + dy, flip]);
    }
  }
  for (const key of taken) found.delete(key);
  const edges = new Map<string, string[]>(), edge = (a: string, b: string) => { const row = edges.get(a); if (row) row.push(b); else edges.set(a, [b]); };
  for (const key of found) {
    const [x, y] = key.split(",").map(Number);
    if (!found.has(name(x, y - 1))) edge(name(x, y), name(x + 1, y));
    if (!found.has(name(x + 1, y))) edge(name(x + 1, y), name(x + 1, y + 1));
    if (!found.has(name(x, y + 1))) edge(name(x + 1, y + 1), name(x, y + 1));
    if (!found.has(name(x - 1, y))) edge(name(x, y + 1), name(x, y));
  }
  const loops: Vec2[][] = [];
  for (const first of edges.keys()) while (edges.get(first)?.length) {
    const loop: Vec2[] = [];
    for (let now = first; ;) {
      const [x, y] = now.split(",").map(Number), next = edges.get(now)!.pop()!;
      loop.push({ x: origin.x + (x - 0.5) * dpi, y: origin.y + (y - 0.5) * dpi });
      if (next === first) break;
      now = next;
    }
    loops.push(loop.filter((p, i) => { const a = loop[(i || loop.length) - 1], b = loop[(i + 1) % loop.length]; return (a.x === p.x) !== (p.x === b.x); }));
  }
  return loops;
}

/** Shortest route to any free cell from which the target is within `feet` and in view. */
export function approach(unit: Unit, target: Unit, feet: number, units: Unit[], field: Field, rules: Rules): Route | null {
  const span = Math.floor(feet / field.feet) + Math.ceil((unit.size + target.size) / 2) - 1;
  const base = snap(unit, target.center, field), spots: { at: Vec2; near: number }[] = [];
  for (let dx = -span - 1; dx <= span + 1; dx++) for (let dy = -span - 1; dy <= span + 1; dy++) {
    const at = { x: base.x + dx * field.dpi, y: base.y + dy * field.dpi };
    const d = distance(at, unit.size, target.center, target.size, field, rules.diagonal);
    if (d >= field.feet && d <= feet) spots.push({ at, near: Math.hypot(at.x - unit.center.x, at.y - unit.center.y) });
  }
  spots.sort((a, b) => a.near - b.near);
  let best: Route | null = null;
  for (const { at, near } of spots.slice(0, 60)) {
    if (best && near / field.dpi * field.feet / Math.SQRT2 >= best.feet) break;
    if (cover(at, unit.size, target.center, target.size, field) === "total") continue;
    const r = route(unit, at, units, field, rules);
    if (r && (!best || r.feet < best.feet)) best = r;
  }
  return best;
}

/** Foes whose melee reach the path leaves, with the last point still inside it. */
export function provoked(unit: Unit, points: Vec2[], units: Unit[], field: Field, rules: Rules): { foe: Unit; at: number }[] {
  if (!rules.opportunity || unit.turn.disengage) return [];
  const foes = units.filter(u => u.side !== unit.side && u.hp !== 0 && !u.turn.reaction && u.item.visible);
  return foes.flatMap(foe => {
    const reach = Math.max(5, ...foe.actions.filter(a => a.kind === "attack" && a.group !== "spell").map(a => a.reach ?? 0));
    let inside = false;
    for (let i = 0; i < points.length; i++) {
      const now = distance(points[i], unit.size, foe.center, foe.size, field, rules.diagonal) <= reach;
      if (inside && !now) return [{ foe, at: i - 1 }];
      inside = now;
    }
    return [];
  });
}

export function areaPolygon(area: Area, from: Vec2, to: Vec2, field: Field): Vec2[] {
  const unit = field.dpi / field.feet, size = area.size * unit, angle = Math.atan2(to.y - from.y, to.x - from.x);
  const at = (o: Vec2, a: number, r: number): Vec2 => ({ x: o.x + Math.cos(a) * r, y: o.y + Math.sin(a) * r });
  if (area.shape === "sphere") return Array.from({ length: 48 }, (_, i) => at(to, i / 24 * Math.PI, size));
  if (area.shape === "cone") { const side = Math.hypot(size, size / 2), half = Math.atan(0.5); return [from, at(from, angle - half, side), at(from, angle + half, side)]; }
  const half = (area.width ?? 5) * unit / 2, a = at(from, angle + Math.PI / 2, half), b = at(from, angle - Math.PI / 2, half);
  return [a, b, at(b, angle, size), at(a, angle, size)];
}

export function inArea(unit: Unit, polygon: Vec2[], source: Vec2, field: Field): boolean {
  const offsets = Array.from({ length: unit.size }, (_, i) => (i - (unit.size - 1) / 2) * field.dpi);
  return offsets.some(dx => offsets.some(dy => {
    const p = { x: unit.center.x + dx, y: unit.center.y + dy };
    let hit = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const a = polygon[i], b = polygon[j];
      if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) hit = !hit;
    }
    return hit && !lineCrossesWalls(source, p, field.sight);
  }));
}
