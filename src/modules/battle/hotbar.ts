import { CC_BIND_KEY } from "../hpBar/target";
import type { Action, Unit } from "./types";

export type Deck = "common" | "class" | "item";
export const DECKS: Deck[] = ["common", "class", "item"];
export interface Layout {
  decks: Partial<Record<Deck, string[]>>;
  custom: (string | null)[];
  /** Columns of the outer decks; the class deck takes the rest. */
  cols?: { common: number; item: number };
  sets: { melee?: string; ranged?: string };
}
/** An action with a key that survives sheet edits, unlike its list index. */
export interface Entry { key: string; action: Action; count?: number }

const STORE = "com.obr-suite/battle/hotbar/", LOCK = "com.obr-suite/battle/hotbar-lock";
const empty = (): Layout => ({ decks: {}, custom: [], sets: {} });
export const ownerOf = (unit: Unit): string => { const meta = unit.item.metadata; return String(meta[CC_BIND_KEY] ?? meta["com.bestiary/slug"] ?? unit.id); };
export function readLayout(owner: string): Layout {
  try { return { ...empty(), ...JSON.parse(localStorage.getItem(STORE + owner) ?? "{}") }; } catch { return empty(); }
}
export function saveLayout(owner: string, layout: Layout): void { try { localStorage.setItem(STORE + owner, JSON.stringify(layout)); } catch {} }
export const readLock = (): boolean => { try { return localStorage.getItem(LOCK) === "1"; } catch { return false; } };
export const saveLock = (on: boolean): void => { try { localStorage.setItem(LOCK, on ? "1" : ""); } catch {} };

export function keyed(rows: { action: Action; count?: number }[]): Entry[] {
  const seen = new Map<string, number>();
  return rows.map(row => {
    const base = `${row.action.group}:${row.action.name}`, n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return { ...row, key: n ? `${base}#${n}` : base };
  });
}

export const isPassive = (a: Action) => a.group === "feature" && a.cost === "free" && a.kind === "note";
const home = (a: Action): Deck | null => a.group === "item" ? "item" : a.group === "weapon" || a.group === "common" ? "common" : isPassive(a) ? null : "class";

/** Saved order first, then anything new in its default deck. */
export function decksOf(entries: Entry[], layout: Layout): Record<Deck, Entry[]> {
  const byKey = new Map(entries.map(e => [e.key, e])), placed = new Set(DECKS.flatMap(d => layout.decks[d] ?? []));
  return Object.fromEntries(DECKS.map(d => [d, [...(layout.decks[d] ?? []).flatMap(k => byKey.get(k) ?? []), ...entries.filter(e => !placed.has(e.key) && home(e.action) === d)]])) as Record<Deck, Entry[]>;
}

export type Spot = { deck: Deck | "custom"; index: number } | { set: "melee" | "ranged" };
export function moveTo(layout: Layout, decks: Record<Deck, Entry[]>, key: string, from: number | null, spot: Spot | null): Layout {
  const custom = [...layout.custom];
  if (!spot) {
    if (from === null) return layout;
    custom[from] = null;
    return { ...layout, custom };
  }
  if ("set" in spot) return { ...layout, sets: { ...layout.sets, [spot.set]: key } };
  if (spot.deck === "custom") {
    while (custom.length <= spot.index) custom.push(null);
    const old = custom[spot.index];
    custom[spot.index] = key;
    if (from !== null && from !== spot.index) custom[from] = old;
    return { ...layout, custom };
  }
  const next = Object.fromEntries(DECKS.map(d => [d, decks[d].map(e => e.key)])) as Record<Deck, string[]>, row = next[spot.deck], was = row.indexOf(key);
  for (const d of DECKS) next[d] = next[d].filter(k => k !== key);
  next[spot.deck].splice(was >= 0 && was < spot.index ? spot.index - 1 : spot.index, 0, key);
  return { ...layout, decks: next };
}
