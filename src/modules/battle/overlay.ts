import OBR, { buildCurve, buildLabel, buildShape, type Item } from "@owlbear-rodeo/sdk";
import { BATTLE, type Unit } from "./types";
import type { Vec2 } from "../follow/pathfinding";

export interface Drawing {
  path?: Vec2[];
  /** Part of the path past the movement budget. */
  over?: Vec2[];
  area?: Vec2[];
  /** Outlines of the cells still within reach. */
  reach?: Vec2[][];
  rings?: { unit: Unit; color: string }[];
  label?: { at: Vec2; text: string; color: string };
}

const GOLD = "#e8c46a", RED = "#e0523f";
const id = (name: string) => `${BATTLE}/overlay/${name}`;
let drawn = new Set<string>(), queue: Promise<void> = Promise.resolve();

function items(d: Drawing, dpi: number): Item[] {
  const out: Item[] = [], line = (name: string, points: Vec2[], color: string) => buildCurve().id(id(name)).name(name).layer("POINTER").disableHit(true).locked(true)
    .points(points).tension(0).closed(false).fillOpacity(0).strokeColor(color).strokeOpacity(0.95).strokeWidth(dpi / 18).strokeDash([dpi / 9, dpi / 9]).build();
  d.reach?.forEach((points, i) => out.push(buildCurve().id(id(`reach-${i}`)).name("reach").layer("POINTER").disableHit(true).locked(true).points(points).tension(0).closed(true)
    .fillColor(GOLD).fillOpacity(0.07).strokeColor(GOLD).strokeOpacity(0.55).strokeWidth(dpi / 45).build()));
  if (d.area) out.push(buildCurve().id(id("area")).name("area").layer("POINTER").disableHit(true).locked(true).points(d.area).tension(0).closed(true)
    .fillColor(RED).fillOpacity(0.22).strokeColor(RED).strokeOpacity(0.9).strokeWidth(dpi / 40).build());
  if (d.path && d.path.length > 1) out.push(line("path", d.path, GOLD));
  if (d.over && d.over.length > 1) out.push(line("over", d.over, RED));
  d.rings?.forEach(({ unit, color }, i) => out.push(buildShape().id(id(`ring-${i}`)).name("ring").layer("POINTER").disableHit(true).locked(true).shapeType("CIRCLE")
    .width(unit.size * dpi).height(unit.size * dpi).position(unit.center).fillOpacity(0).strokeColor(color).strokeOpacity(1).strokeWidth(dpi / 22).build()));
  if (d.label) out.push(buildLabel().id(id("label")).name("label").layer("POINTER").disableHit(true).locked(true).position(d.label.at).plainText(d.label.text)
    .fontSize(14).fontWeight(600).padding(6).cornerRadius(6).fillColor(d.label.color).backgroundColor("#17120e").backgroundOpacity(0.92).pointerWidth(0).pointerHeight(0).pointerDirection("DOWN").build());
  return out;
}

export function draw(d: Drawing, dpi: number): Promise<void> {
  return queue = queue.then(async () => {
    const next = items(d, dpi), ids = new Set(next.map(i => i.id)), stale = [...drawn].filter(i => !ids.has(i));
    const add = next.filter(i => !drawn.has(i.id)), change = new Map(next.filter(i => drawn.has(i.id)).map(i => [i.id, i as any]));
    if (stale.length) await OBR.scene.local.deleteItems(stale);
    if (change.size) await OBR.scene.local.updateItems([...change.keys()], drafts => {
      for (const draft of drafts as any[]) {
        const to = change.get(draft.id);
        draft.position = to.position;
        draft.style = to.style;
        for (const k of ["points", "text", "width", "height"]) if (k in to) draft[k] = to[k];
      }
    });
    if (add.length) await OBR.scene.local.addItems(add);
    drawn = ids;
  }).catch(error => { drawn = new Set(); console.warn("[battle] overlay failed", error); });
}
export const erase = () => draw({}, 1);
