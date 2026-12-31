export interface Vec { x: number; y: number }
/** Owlbear Rodeo item, kept verbatim so scenes export without conversion. */
export interface TableItem {
  id: string; type: string; name: string; layer: string; visible: boolean; locked: boolean; zIndex: number;
  position: Vec; rotation: number; scale: Vec; metadata: Record<string, unknown>;
  createdUserId: string; lastModified: string; lastModifiedUserId: string;
  attachedTo?: string; disableHit?: boolean; disableAttachmentBehavior?: string[];
  [key: string]: any;
}
export type Update = Partial<TableItem> & { id: string; unset?: string[] };
export type ItemOp =
  | { k: 'add'; items: TableItem[] }
  | { k: 'update'; updates: Update[]; by: string; at: string }
  | { k: 'delete'; ids: string[] };
export type MetaUpdate = { set: Record<string, unknown>; unset: string[] };
export interface Grid { dpi: number; scale: string; color: string; opacity: number; width: number; type: string; measurement: string; lineType: string }
export interface Fog { filled: boolean; color: string; strokeWidth: number }
export interface Player { id: string; connectionId: string; name: string; color: string; role: 'GM' | 'PLAYER'; selection?: string[]; metadata: Record<string, unknown>; syncView: boolean }

export const DEFAULT_GRID: Grid = { dpi: 150, scale: '5ft', color: '#000000', opacity: 0.4, width: 2, type: 'SQUARE', measurement: 'CHEBYSHEV', lineType: 'SOLID' };
export const DEFAULT_FOG: Fog = { filled: false, color: '#222222', strokeWidth: 5 };

const keeps = (item: TableItem, behavior: string) => item.disableAttachmentBehavior?.includes(behavior);

export function withAttachments(items: Map<string, TableItem>, ids: Iterable<string>): TableItem[] {
  const found = new Set(ids);
  for (let grew = true; grew;) {
    grew = false;
    for (const item of items.values()) if (item.attachedTo && !found.has(item.id) && found.has(item.attachedTo)) { found.add(item.id); grew = true; }
  }
  return [...found].map(id => items.get(id)).filter((x): x is TableItem => !!x);
}

/** Moves the attachments of a changed parent; returns the ids it touched. */
export function follow(items: Map<string, TableItem>, before: TableItem, after: TableItem, skip: Set<string>, touched: Set<string> = new Set()): Set<string> {
  const turn = after.rotation - before.rotation, sx = after.scale.x / (before.scale.x || 1), sy = after.scale.y / (before.scale.y || 1);
  if (before.position.x === after.position.x && before.position.y === after.position.y && !turn && sx === 1 && sy === 1) return touched;
  for (const child of [...items.values()]) {
    if (child.attachedTo !== after.id || skip.has(child.id) || touched.has(child.id)) continue;
    let x = child.position.x - before.position.x, y = child.position.y - before.position.y;
    const next = { ...child };
    if (!keeps(child, 'SCALE')) {
      const a = -before.rotation * Math.PI / 180, u = (x * Math.cos(a) - y * Math.sin(a)) * sx, v = (x * Math.sin(a) + y * Math.cos(a)) * sy;
      x = u * Math.cos(a) + v * Math.sin(a); y = -u * Math.sin(a) + v * Math.cos(a);
      next.scale = { x: child.scale.x * sx, y: child.scale.y * sy };
    }
    if (turn && !keeps(child, 'ROTATION')) {
      const a = turn * Math.PI / 180;
      [x, y] = [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
      next.rotation = child.rotation + turn;
    }
    next.position = keeps(child, 'POSITION') ? child.position : { x: after.position.x + x, y: after.position.y + y };
    items.set(child.id, next);
    touched.add(child.id);
    follow(items, child, next, skip, touched);
  }
  return touched;
}

/** Applies one operation in place; returns the ids that changed and the ids that were removed. */
export function applyItemOp(items: Map<string, TableItem>, op: ItemOp): { changed: Set<string>; removed: Set<string> } {
  const changed = new Set<string>(), removed = new Set<string>();
  if (op.k === 'add') for (const item of op.items) { items.set(item.id, item); changed.add(item.id); }
  if (op.k === 'delete') {
    const asked = new Set(op.ids);
    for (const item of withAttachments(items, op.ids)) if (asked.has(item.id) || !keeps(item, 'DELETE')) { items.delete(item.id); removed.add(item.id); }
  }
  if (op.k === 'update') {
    const skip = new Set(op.updates.map(u => u.id));
    for (const { unset, ...update } of op.updates) {
      const before = items.get(update.id);
      if (!before) continue;
      const after = { ...before, ...update, lastModified: op.at, lastModifiedUserId: op.by } as TableItem;
      for (const key of unset ?? []) delete after[key];
      items.set(after.id, after);
      changed.add(after.id);
      for (const id of follow(items, before, after, skip)) changed.add(id);
    }
  }
  return { changed, removed };
}

export function applyMeta(target: Record<string, unknown>, update: MetaUpdate): Record<string, unknown> {
  const next = { ...target, ...update.set };
  for (const key of update.unset) delete next[key];
  return next;
}
