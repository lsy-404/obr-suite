import type { Fog, TableItem, Vec } from "./items";
import { hidden, sorted, toWorld, type Box, type View } from "./geometry";

export interface Segment { a: Vec; b: Vec; oneSided: boolean; blocking: boolean; opaque: boolean }

export function wallSegments(items: Iterable<TableItem>): Segment[] {
  const out: Segment[] = [];
  for (const item of items) {
    if (item.type !== "WALL") continue;
    const points = (item.points as Vec[]).map(p => toWorld(item, p.x, p.y));
    for (let i = 1; i < points.length; i++) out.push({ a: points[i - 1], b: points[i], oneSided: item.doubleSided === false, blocking: item.blocking !== false, opaque: item.visible });
  }
  return out;
}
const side = (a: Vec, b: Vec, p: Vec) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
/** Whether moving from p to q crosses a wall that stops movement. */
export const blocked = (walls: Segment[], p: Vec, q: Vec): boolean => walls.some(w => w.blocking && side(w.a, w.b, p) * side(w.a, w.b, q) < 0 && side(p, q, w.a) * side(p, q, w.b) < 0);

const layer = () => document.createElement("canvas").getContext("2d")!;
const mask = layer(), beam = layer(), sight = layer(), union = layer();

/** Paints what a light at `from` reaches: a disc minus the shadow of every wall. */
function cast(ctx: CanvasRenderingContext2D, light: TableItem, reach: number, walls: Segment[], soft: boolean): void {
  const { x, y } = light.position, outer = light.outerAngle ?? 360;
  ctx.globalCompositeOperation = "source-over";
  if (soft) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, reach), edge = Math.max(0, Math.min(0.98, 1 - (light.falloff ?? 0.2) * 0.35));
    g.addColorStop(0, "#fff"); g.addColorStop(edge, "#fff"); g.addColorStop(1, "#fff0");
    ctx.fillStyle = g;
  } else ctx.fillStyle = "#fff";
  ctx.beginPath();
  if (outer < 360) {
    const mid = (light.rotation - 90) * Math.PI / 180, half = outer * Math.PI / 360;
    ctx.moveTo(x, y); ctx.arc(x, y, reach, mid - half, mid + half); ctx.closePath();
  } else ctx.arc(x, y, reach, 0, 7);
  ctx.fill();
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = "#000";
  ctx.beginPath();
  const far = reach * 3;
  for (const w of walls) {
    const near = Math.min(Math.hypot(w.a.x - x, w.a.y - y), Math.hypot(w.b.x - x, w.b.y - y)) - Math.hypot(w.a.x - w.b.x, w.a.y - w.b.y);
    if (near > reach) continue;
    const s = side(w.a, w.b, light.position);
    if (!s || w.oneSided && s > 0) continue;
    // 统一绕向，使重叠阴影在同一路径内不会互相抵消
    const [a, b] = s > 0 ? [w.a, w.b] : [w.b, w.a];
    const push = (p: Vec) => { const d = Math.hypot(p.x - x, p.y - y) || 1e-6, k = (d + far) / d; return { x: x + (p.x - x) * k, y: y + (p.y - y) * k }; };
    const c = push(b), d = push(a), m = push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.lineTo(m.x, m.y); ctx.lineTo(d.x, d.y); ctx.closePath();
  }
  ctx.fill();
}

/** Draws the fog layer; lights and hidden fog shapes open it up. */
export function drawFog(target: CanvasRenderingContext2D, items: Map<string, TableItem>, fog: Fog, view: View, screen: { width: number; height: number }, extent: Box, gm: boolean, shape: (ctx: CanvasRenderingContext2D, item: TableItem) => void): void {
  const shapes = sorted(items.values()).filter(i => i.layer === "FOG" && i.type !== "WALL" && i.type !== "LIGHT");
  if (!fog.filled && !shapes.length) return;
  const k = Math.min(1, devicePixelRatio), width = Math.ceil(screen.width * k), height = Math.ceil(screen.height * k);
  const reset = (ctx: CanvasRenderingContext2D) => {
    if (ctx.canvas.width !== width || ctx.canvas.height !== height) { ctx.canvas.width = width; ctx.canvas.height = height; }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, width, height);
    ctx.setTransform(k * view.scale, 0, 0, k * view.scale, k * view.position.x, k * view.position.y);
  };
  const stamp = (to: CanvasRenderingContext2D, from: CanvasRenderingContext2D, mode: GlobalCompositeOperation) => {
    to.save(); to.setTransform(1, 0, 0, 1, 0, 0); to.globalCompositeOperation = mode; to.drawImage(from.canvas, 0, 0); to.restore();
  };
  reset(mask);
  if (fog.filled) { mask.save(); mask.setTransform(1, 0, 0, 1, 0, 0); mask.fillStyle = fog.color; mask.fillRect(0, 0, width, height); mask.restore(); }
  for (const item of shapes) {
    const off = hidden(item, items);
    if (off && !fog.filled) continue;
    mask.save();
    mask.globalCompositeOperation = off ? "destination-out" : "source-over";
    shape(mask, { ...item, style: { ...item.style, fillColor: off ? "#000" : fog.color, fillOpacity: 1, strokeColor: off ? "#000" : fog.color, strokeOpacity: 1 } });
    mask.restore();
  }
  const lights = [...items.values()].filter(i => i.type === "LIGHT" && !hidden(i, items)), walls = wallSegments(items.values()).filter(w => w.opaque);
  const primary = lights.filter(l => l.lightType === "PRIMARY"), secondary = lights.filter(l => l.lightType === "SECONDARY");
  for (const light of lights) if (light.lightType !== "SECONDARY") { reset(beam); cast(beam, light, light.attenuationRadius, walls, true); stamp(mask, beam, "destination-out"); }
  if (secondary.length && primary.length) {
    reset(union);
    const reach = Math.hypot(extent.width, extent.height) + 1000;
    for (const light of primary) { reset(sight); cast(sight, light, reach, walls, false); stamp(union, sight, "source-over"); }
    for (const light of secondary) { reset(beam); cast(beam, light, light.attenuationRadius, walls, true); stamp(beam, union, "destination-in"); stamp(mask, beam, "destination-out"); }
  }
  target.save();
  target.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  target.globalAlpha = gm ? 0.5 : 1;
  target.drawImage(mask.canvas, 0, 0, screen.width, screen.height);
  target.restore();
}
