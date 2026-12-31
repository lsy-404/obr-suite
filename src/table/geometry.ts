import type { TableItem, Vec } from "./items";

export interface Box { min: Vec; max: Vec; width: number; height: number; center: Vec }
export interface View { position: Vec; scale: number }

export const LAYERS = ["MAP", "GRID", "DRAWING", "PROP", "MOUNT", "CHARACTER", "ATTACHMENT", "NOTE", "TEXT", "RULER", "FOG", "POINTER", "POST_PROCESS", "CONTROL", "POPOVER"];
const rank = new Map(LAYERS.map((layer, i) => [layer, i]));
export const sorted = (items: Iterable<TableItem>): TableItem[] => [...items].sort((a, b) => (rank.get(a.layer) ?? 0) - (rank.get(b.layer) ?? 0) || a.zIndex - b.zIndex);

let sceneDpi = 150;
export const setDpi = (dpi: number): void => { sceneDpi = dpi; };

const canvas = document.createElement("canvas").getContext("2d")!;
const lineCache = new Map<string, { lines: string[]; width: number }>();
export const FONT = "Roboto, system-ui, 'PingFang SC', 'Microsoft YaHei', sans-serif";
export function textFont(style: any): string { return `${style.fontWeight || 400} ${style.fontSize || 24}px ${style.fontFamily && style.fontFamily !== "Roboto" ? `${style.fontFamily}, ` : ""}${FONT}`; }

export function plainText(content: any): string {
  if (content?.type !== "RICH") return content?.plainText ?? "";
  const walk = (node: any): string => typeof node.text === "string" ? node.text : (node.children ?? []).map(walk).join("");
  return (content.richText ?? []).map(walk).join("\n");
}
export function textLines(content: any): { lines: string[]; width: number } {
  const style = content?.style ?? {}, text = plainText(content), max = typeof content?.width === "number" ? content.width - 2 * (style.padding || 0) : Infinity;
  const key = `${textFont(style)}|${max}|${text}`, hit = lineCache.get(key);
  if (hit) return hit;
  canvas.font = textFont(style);
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.match(/[ \t]+|[\u2e80-\uffef]|[^\s\u2e80-\uffef]+/g) ?? [""]) {
      if (line && canvas.measureText(line + word).width > max) { lines.push(line); line = word.trimStart(); }
      else line += word;
    }
    lines.push(line);
  }
  const out = { lines, width: Math.max(0, ...lines.map(l => canvas.measureText(l).width)) };
  if (lineCache.size > 2000) lineCache.clear();
  lineCache.set(key, out);
  return out;
}
export function textSize(content: any): { width: number; height: number } {
  const style = content?.style ?? {}, pad = 2 * (style.padding || 0), { lines, width } = textLines(content);
  return {
    width: typeof content?.width === "number" ? content.width : width + pad,
    height: typeof content?.height === "number" ? content.height : lines.length * (style.fontSize || 24) * (style.lineHeight || 1.5) + pad,
  };
}

/** Corner or outline points in item space. */
export function localPoints(item: TableItem): [number, number][] {
  const rect = (x: number, y: number, w: number, h: number): [number, number][] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  switch (item.type) {
    case "IMAGE": case "BILLBOARD": {
      const k = sceneDpi / (item.grid?.dpi || sceneDpi);
      return rect(-item.grid.offset.x * k, -item.grid.offset.y * k, item.image.width * k, item.image.height * k);
    }
    case "SHAPE": return item.shapeType === "RECTANGLE" ? rect(0, 0, item.width, item.height) : rect(-item.width / 2, -item.height / 2, item.width, item.height);
    case "EFFECT": return rect(0, 0, item.width || 0, item.height || 0);
    case "LINE": case "RULER": return [item.startPosition, item.endPosition].map((p: Vec) => [p.x, p.y]);
    case "CURVE": case "WALL": return (item.points ?? []).map((p: Vec) => [p.x, p.y]);
    case "PATH": return (item.commands ?? []).flatMap(([c, ...v]: number[]) => c === 5 ? [] : c === 3 ? [[v[0], v[1]], [v[2], v[3]]] : Array.from({ length: v.length / 2 }, (_, i) => [v[2 * i], v[2 * i + 1]]));
    case "TEXT": { const s = textSize(item.text); return rect(0, 0, s.width, s.height); }
    case "LABEL": { const s = textSize(item.text); return rect(-s.width / 2, -s.height / 2, s.width, s.height); }
    case "POINTER": { const r = item.radius || 10; return rect(-r, -r, 2 * r, 2 * r); }
    default: return rect(-10, -10, 20, 20);
  }
}
export function toWorld(item: TableItem, x: number, y: number): Vec {
  const a = item.rotation * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), u = x * item.scale.x, v = y * item.scale.y;
  return { x: item.position.x + u * c - v * s, y: item.position.y + u * s + v * c };
}
export function toLocal(item: TableItem, p: Vec): Vec {
  const a = -item.rotation * Math.PI / 180, x = p.x - item.position.x, y = p.y - item.position.y;
  return { x: (x * Math.cos(a) - y * Math.sin(a)) / (item.scale.x || 1e-6), y: (x * Math.sin(a) + y * Math.cos(a)) / (item.scale.y || 1e-6) };
}
export const boxOf = (points: Vec[]): Box => {
  const min = { x: Infinity, y: Infinity }, max = { x: -Infinity, y: -Infinity };
  for (const p of points) { min.x = Math.min(min.x, p.x); min.y = Math.min(min.y, p.y); max.x = Math.max(max.x, p.x); max.y = Math.max(max.y, p.y); }
  if (!points.length) min.x = min.y = max.x = max.y = 0;
  return { min, max, width: max.x - min.x, height: max.y - min.y, center: { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 } };
};
export const bounds = (item: TableItem): Box => {
  const points = localPoints(item);
  return boxOf(points.length ? points.map(([x, y]) => toWorld(item, x, y)) : [item.position]);
};
export const boundsOf = (items: TableItem[]): Box => boxOf(items.flatMap(i => { const b = bounds(i); return [b.min, b.max]; }));

export function hidden(item: TableItem, items: Map<string, TableItem>): boolean {
  for (let at: TableItem | undefined = item, depth = 0; at && depth < 16; depth++) {
    if (!at.visible) return true;
    if (at.disableAttachmentBehavior?.includes("VISIBLE")) return false;
    at = at.attachedTo ? items.get(at.attachedTo) : undefined;
  }
  return false;
}
export function lockedBy(item: TableItem, items: Map<string, TableItem>): boolean {
  for (let at: TableItem | undefined = item, depth = 0; at && depth < 16; depth++) {
    if (at.locked) return true;
    if (at.disableAttachmentBehavior?.includes("LOCKED")) return false;
    at = at.attachedTo ? items.get(at.attachedTo) : undefined;
  }
  return false;
}

const segmentDistance = (p: Vec, a: [number, number], b: [number, number]): number => {
  const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p.x - a[0]) * dx + (p.y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - a[0] - t * dx, p.y - a[1] - t * dy);
};
function contains(item: TableItem, p: Vec, tolerance: number): boolean {
  const q = toLocal(item, p), points = localPoints(item), k = tolerance / (Math.abs(item.scale.x) || 1);
  const near = (closed: boolean) => points.some((a, i) => (i + 1 < points.length || closed) && segmentDistance(q, a, points[(i + 1) % points.length]) <= (item.style?.strokeWidth || 0) / 2 + k);
  const inside = () => { let odd = false; points.forEach(([x, y], i) => { const [u, v] = points[(i + points.length - 1) % points.length]; if (y > q.y !== v > q.y && q.x < (u - x) * (q.y - y) / (v - y) + x) odd = !odd; }); return odd; };
  if (item.type === "LINE" || item.type === "RULER") return near(false);
  if (item.type === "CURVE") return near(!!item.style?.closed) || !!item.style?.closed && item.style.fillOpacity > 0 && inside();
  if (item.type === "PATH") return near(false) || inside();
  if (item.type === "SHAPE" && item.shapeType === "CIRCLE") return Math.hypot(q.x / (item.width / 2 + k), q.y / (item.height / 2 + k)) <= 1;
  return inside();
}
export function hit(items: Map<string, TableItem>, p: Vec, gm: boolean, scale: number, accept: (item: TableItem) => boolean = () => true): TableItem | undefined {
  const order = sorted(items.values());
  for (let i = order.length - 1; i >= 0; i--) {
    const item = order[i];
    if (item.disableHit || item.type === "WALL" || item.type === "LIGHT" || item.type === "EFFECT" || !accept(item) || !gm && hidden(item, items)) continue;
    if (contains(item, p, 5 / scale)) return item;
  }
}
