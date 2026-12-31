import type { Fog, Grid, TableItem, Vec } from "./items";
import { bounds, boundsOf, FONT, hidden, localPoints, sorted, textFont, textLines, textSize, type Box, type View } from "./geometry";
import { drawEffect } from "./effects";
import { drawFog } from "./light";

export interface Scene { items: Map<string, TableItem>; grid: Grid; fog: Fog; view: View; selection: string[]; gm: boolean; handles: boolean; marquee?: { from: Vec; to: Vec } }

const images = new Map<string, HTMLImageElement>();
let onLoad = () => {};
export const whenImageLoads = (redraw: () => void): void => { onLoad = redraw; };
function image(url: string): HTMLImageElement | null {
  let el = images.get(url);
  if (!el) { el = new Image(); el.onload = () => onLoad(); el.src = url; images.set(url, el); }
  return el.complete && el.naturalWidth ? el : null;
}
const BLEND: Record<string, GlobalCompositeOperation> = { PLUS: "lighter", SCREEN: "screen", OVERLAY: "overlay", DARKEN: "darken", LIGHTEN: "lighten", COLOR_DODGE: "color-dodge", COLOR_BURN: "color-burn", HARD_LIGHT: "hard-light", SOFT_LIGHT: "soft-light", DIFFERENCE: "difference", EXCLUSION: "exclusion", MULTIPLY: "multiply", HUE: "hue", SATURATION: "saturation", COLOR: "color", LUMINOSITY: "luminosity" };

function trace(item: TableItem): Path2D {
  const p = new Path2D(), points = localPoints(item);
  if (item.type === "PATH") {
    for (const [c, ...v] of item.commands ?? []) {
      if (c === 0) p.moveTo(v[0], v[1]); else if (c === 1) p.lineTo(v[0], v[1]); else if (c === 2 || c === 3) p.quadraticCurveTo(v[0], v[1], v[2], v[3]);
      else if (c === 4) p.bezierCurveTo(v[0], v[1], v[2], v[3], v[4], v[5]); else p.closePath();
    }
    return p;
  }
  if (item.type === "SHAPE" && item.shapeType !== "RECTANGLE") {
    const w = item.width / 2, h = item.height / 2;
    if (item.shapeType === "CIRCLE") { p.ellipse(0, 0, Math.abs(w), Math.abs(h), 0, 0, Math.PI * 2); return p; }
    const n = item.shapeType === "TRIANGLE" ? 3 : 6;
    for (let i = 0; i < n; i++) { const a = i * 2 * Math.PI / n; i ? p.lineTo(w * Math.sin(a), -h * Math.cos(a)) : p.moveTo(w * Math.sin(a), -h * Math.cos(a)); }
    p.closePath();
    return p;
  }
  const closed = item.type === "SHAPE" || !!item.style?.closed, tension = item.type === "CURVE" ? item.style?.tension ?? 0 : 0, n = points.length;
  points.forEach(([x, y], i) => {
    if (!i) return p.moveTo(x, y);
    if (!tension || n < 3) return p.lineTo(x, y);
    const at = (k: number) => closed ? points[(k + n) % n] : points[Math.max(0, Math.min(n - 1, k))], a = at(i - 2), b = at(i - 1), d = at(i + 1), t = tension / 3;
    p.bezierCurveTo(b[0] + (x - a[0]) * t, b[1] + (y - a[1]) * t, x - (d[0] - b[0]) * t, y - (d[1] - b[1]) * t, x, y);
  });
  if (closed && n) p.closePath();
  return p;
}
export function drawPath(ctx: CanvasRenderingContext2D, item: TableItem): void {
  const path = trace(item), s = item.style ?? {}, alpha = ctx.globalAlpha;
  if (s.fillColor && s.fillOpacity > 0) { ctx.globalAlpha = alpha * s.fillOpacity; ctx.fillStyle = s.fillColor; ctx.fill(path, item.fillRule === "evenodd" ? "evenodd" : "nonzero"); }
  if (s.strokeWidth > 0 && s.strokeOpacity > 0) {
    ctx.globalAlpha = alpha * s.strokeOpacity; ctx.strokeStyle = s.strokeColor; ctx.lineWidth = s.strokeWidth; ctx.lineJoin = ctx.lineCap = "round";
    ctx.setLineDash(s.strokeDash ?? []); ctx.stroke(path); ctx.setLineDash([]);
  }
  ctx.globalAlpha = alpha;
}
function place(ctx: CanvasRenderingContext2D, item: TableItem): void {
  ctx.translate(item.position.x, item.position.y);
  ctx.rotate(item.rotation * Math.PI / 180);
  ctx.scale(item.scale.x || 1e-6, item.scale.y || 1e-6);
}
function drawText(ctx: CanvasRenderingContext2D, content: any, x: number, y: number, width: number, height: number): void {
  const s = content.style ?? {}, size = s.fontSize || 24, step = size * (s.lineHeight || 1.5), pad = s.padding || 0, { lines } = textLines(content), alpha = ctx.globalAlpha;
  ctx.font = textFont(s);
  ctx.textAlign = s.textAlign === "LEFT" ? "left" : s.textAlign === "RIGHT" ? "right" : "center";
  ctx.textBaseline = "middle";
  const tx = s.textAlign === "LEFT" ? x + pad : s.textAlign === "RIGHT" ? x + width - pad : x + width / 2;
  const total = lines.length * step, top = s.textAlignVertical === "TOP" ? y + pad : s.textAlignVertical === "BOTTOM" ? y + height - pad - total : y + (height - total) / 2;
  lines.forEach((line, i) => {
    const ty = top + step * (i + 0.5);
    if (s.strokeWidth > 0) { ctx.globalAlpha = alpha * (s.strokeOpacity ?? 1); ctx.strokeStyle = s.strokeColor; ctx.lineWidth = s.strokeWidth * 2; ctx.lineJoin = "round"; ctx.strokeText(line, tx, ty); }
    ctx.globalAlpha = alpha * (s.fillOpacity ?? 1); ctx.fillStyle = s.fillColor || "#fff"; ctx.fillText(line, tx, ty);
  });
  ctx.globalAlpha = alpha;
}
/** Items with view-scale limits keep a readable size at any zoom. */
function fixedScale(style: any, scale: number): number {
  const wanted = Math.min(style?.maxViewScale ?? Infinity, Math.max(style?.minViewScale ?? 0, scale));
  return wanted / scale;
}

function drawItem(ctx: CanvasRenderingContext2D, item: TableItem, view: View, screen: { width: number; height: number }): void {
  if (item.type === "WALL" || item.type === "LIGHT") return;
  if (item.type === "EFFECT") {
    ctx.globalCompositeOperation = BLEND[item.blendMode] ?? "source-over";
    if (item.effectType !== "VIEWPORT") place(ctx, item);
    return drawEffect(ctx, item, view, screen);
  }
  place(ctx, item);
  if (item.type === "IMAGE" || item.type === "BILLBOARD") {
    const [[x, y], , [x2, y2]] = localPoints(item), el = image(item.image.url);
    if (item.type === "BILLBOARD") { const k = fixedScale(item.style, view.scale); ctx.scale(k, k); }
    if (el) ctx.drawImage(el, x, y, x2 - x, y2 - y);
    else { ctx.fillStyle = "#8884"; ctx.fillRect(x, y, x2 - x, y2 - y); }
    return;
  }
  if (item.type === "TEXT") { const s = textSize(item.text); return drawText(ctx, item.text, 0, 0, s.width, s.height); }
  if (item.type === "LABEL") {
    const k = fixedScale(item.style, view.scale), { width: w, height: h } = textSize(item.text), st = item.style, pw = st.pointerWidth ?? 0, ph = st.pointerHeight ?? 0;
    ctx.scale(k, k);
    const [dx, dy] = { UP: [0, h / 2 + ph], DOWN: [0, -h / 2 - ph], LEFT: [w / 2 + ph, 0], RIGHT: [-w / 2 - ph, 0] }[st.pointerDirection as string] ?? [0, 0];
    ctx.translate(dx, dy);
    if (st.backgroundOpacity > 0) {
      const alpha = ctx.globalAlpha;
      ctx.globalAlpha = alpha * st.backgroundOpacity; ctx.fillStyle = st.backgroundColor;
      ctx.beginPath(); ctx.roundRect(-w / 2, -h / 2, w, h, st.cornerRadius ?? 0);
      if (st.pointerDirection === "DOWN") { ctx.moveTo(-pw / 2, h / 2); ctx.lineTo(0, h / 2 + ph); ctx.lineTo(pw / 2, h / 2); }
      if (st.pointerDirection === "UP") { ctx.moveTo(-pw / 2, -h / 2); ctx.lineTo(0, -h / 2 - ph); ctx.lineTo(pw / 2, -h / 2); }
      ctx.fill(); ctx.globalAlpha = alpha;
    }
    return drawText(ctx, item.text, -w / 2, -h / 2, w, h);
  }
  if (item.type === "POINTER") { ctx.beginPath(); ctx.arc(0, 0, item.radius || 10, 0, 7); ctx.fillStyle = item.color; ctx.fill(); return; }
  if (item.type === "RULER") {
    const { startPosition: a, endPosition: b } = item, size = 16 / view.scale;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    ctx.lineCap = "round"; ctx.setLineDash(item.style?.variant === "DASHED" ? [12 / view.scale, 10 / view.scale] : []);
    ctx.strokeStyle = "#000a"; ctx.lineWidth = 7 / view.scale; ctx.stroke(); ctx.strokeStyle = "#fff"; ctx.lineWidth = 4 / view.scale; ctx.stroke(); ctx.setLineDash([]);
    return caption(ctx, item.measurement, b.x, b.y - size * 1.6, size);
  }
  drawPath(ctx, item);
}
function caption(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number): void {
  ctx.font = `600 ${size}px ${FONT}`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  const w = ctx.measureText(text).width + size;
  ctx.fillStyle = "#101319cc"; ctx.beginPath(); ctx.roundRect(x - w / 2, y - size * 0.8, w, size * 1.6, size * 0.4); ctx.fill();
  ctx.fillStyle = "#fff"; ctx.fillText(text, x, y);
}
function drawGrid(ctx: CanvasRenderingContext2D, grid: Grid, view: View, area: Box): void {
  if (!(grid.opacity > 0) || grid.dpi * view.scale < 5) return;
  const from = { x: Math.floor(area.min.x / grid.dpi), y: Math.floor(area.min.y / grid.dpi) }, to = { x: Math.ceil(area.max.x / grid.dpi), y: Math.ceil(area.max.y / grid.dpi) };
  ctx.beginPath();
  for (let x = from.x; x <= to.x; x++) { ctx.moveTo(x * grid.dpi, area.min.y); ctx.lineTo(x * grid.dpi, area.max.y); }
  for (let y = from.y; y <= to.y; y++) { ctx.moveTo(area.min.x, y * grid.dpi); ctx.lineTo(area.max.x, y * grid.dpi); }
  ctx.globalAlpha = grid.opacity; ctx.strokeStyle = { DARK: "#000", LIGHT: "#fff", HIGHLIGHT: "#bb99ff" }[grid.color] ?? grid.color; ctx.lineWidth = Math.max(grid.width, 0.7 / view.scale);
  if (grid.lineType === "DASHED") ctx.setLineDash([grid.dpi / 10, grid.dpi / 10]);
  ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
}

export const HANDLE = 7;
/** Screen positions of the resize and rotate handles around a box. */
export const handles = (box: Box, view: View): { resize: Vec; rotate: Vec } => ({
  resize: { x: box.max.x * view.scale + view.position.x + 6, y: box.max.y * view.scale + view.position.y + 6 },
  rotate: { x: box.center.x * view.scale + view.position.x, y: box.min.y * view.scale + view.position.y - 26 },
});

export function draw(canvas: HTMLCanvasElement, scene: Scene): void {
  const ctx = canvas.getContext("2d")!, dpr = devicePixelRatio, screen = { width: innerWidth, height: innerHeight }, { view, items } = scene;
  const w = Math.round(screen.width * dpr), h = Math.round(screen.height * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, screen.width, screen.height);
  ctx.translate(view.position.x, view.position.y); ctx.scale(view.scale, view.scale);
  const seen: Box = { min: { x: -view.position.x / view.scale, y: -view.position.y / view.scale }, max: { x: (screen.width - view.position.x) / view.scale, y: (screen.height - view.position.y) / view.scale }, width: 0, height: 0, center: { x: 0, y: 0 } };
  const order = sorted(items.values()), maps = order.filter(i => i.layer === "MAP");
  const extent = maps.length ? boundsOf(maps) : seen;
  const grid = () => drawGrid(ctx, scene.grid, view, { ...seen, min: { x: Math.max(seen.min.x, extent.min.x), y: Math.max(seen.min.y, extent.min.y) }, max: { x: Math.min(seen.max.x, extent.max.x), y: Math.min(seen.max.y, extent.max.y) } });
  const fog = () => drawFog(ctx, items, scene.fog, view, screen, extent, scene.gm, (to, item) => { place(to, item); drawPath(to, item); });
  let gridDone = false, fogDone = false;
  for (const item of order) {
    if (!gridDone && item.layer !== "MAP") { gridDone = true; grid(); }
    if (!fogDone && (item.layer === "POINTER" || item.layer === "POST_PROCESS" || item.layer === "CONTROL" || item.layer === "POPOVER")) { fogDone = true; fog(); }
    if (item.layer === "FOG" && item.type !== "EFFECT") continue;
    const off = hidden(item, items);
    if (off && (!scene.gm || item.type === "EFFECT")) continue;
    if (item.type !== "EFFECT") { const b = bounds(item), m = 200 / view.scale; if (b.max.x + m < seen.min.x || b.max.y + m < seen.min.y || b.min.x - m > seen.max.x || b.min.y - m > seen.max.y) continue; }
    ctx.save();
    if (off) ctx.globalAlpha = 0.45;
    try { drawItem(ctx, item, view, screen); } catch (error) { console.warn("[table] draw", item.type, item.id, error); }
    ctx.restore();
    const label = item.type === "IMAGE" && item.textItemType === "LABEL" ? textLines(item.text).lines.join(" ").trim() : "";
    if (label) { const b = bounds(item), size = Math.max(13 / view.scale, Math.min(24, b.height * 0.18)); ctx.save(); caption(ctx, label, b.center.x, b.max.y + size * 0.4, size); ctx.restore(); }
  }
  if (!gridDone) grid();
  if (!fogDone) fog();
  const chosen = scene.selection.map(id => items.get(id)).filter((i): i is TableItem => !!i);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.strokeStyle = "#e0b65c"; ctx.lineWidth = 2;
  const box = (b: Box, pad = 4) => ctx.strokeRect(b.min.x * view.scale + view.position.x - pad, b.min.y * view.scale + view.position.y - pad, b.width * view.scale + 2 * pad, b.height * view.scale + 2 * pad);
  for (const item of chosen) box(bounds(item));
  if (chosen.length && scene.handles) {
    const { resize, rotate } = handles(boundsOf(chosen), view);
    ctx.fillStyle = "#1a1510";
    for (const p of [resize, rotate]) { ctx.beginPath(); ctx.arc(p.x, p.y, HANDLE, 0, 7); ctx.fill(); ctx.stroke(); }
  }
  if (scene.marquee) {
    const { from, to } = scene.marquee;
    ctx.fillStyle = "#e0b65c22"; ctx.fillRect(from.x, from.y, to.x - from.x, to.y - from.y); ctx.strokeRect(from.x, from.y, to.x - from.x, to.y - from.y);
  }
}
