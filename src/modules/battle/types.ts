import type { Item } from "@owlbear-rodeo/sdk";

export const BATTLE = "com.obr-suite/battle";
export const TURN_KEY = `${BATTLE}/turn`;
export const RULES_KEY = `${BATTLE}/rules`;
export const BC_AIM = `${BATTLE}/aim`;
export const BC_COMMAND = `${BATTLE}/command`;
export const BC_COMMIT = `${BATTLE}/commit`;
export const BC_LOG = `${BATTLE}/log`;
export const BC_LOG_CHANGED = `${BATTLE}/log-changed`;
export const BC_TIP = `${BATTLE}/tip`;
export const BC_ASK = `${BATTLE}/ask`;
export const BC_ANSWER = `${BATTLE}/answer`;
export const BC_STATE = `${BATTLE}/state`;
export const BC_STATE_QUERY = `${BATTLE}/state-query`;

export type Ability = "str" | "dex" | "con" | "int" | "wis" | "cha";
export const ABILITIES: Ability[] = ["str", "dex", "con", "int", "wis", "cha"];
export const ABILITY_NAMES: Record<Ability, string> = { str: "力量", dex: "敏捷", con: "体质", int: "智力", wis: "感知", cha: "魅力" };

export type Cost = "action" | "bonus" | "reaction" | "free";
export type Group = "common" | "weapon" | "spell" | "feature" | "item";
export interface Damage { dice: string; type: string }
export interface Area { shape: "sphere" | "cone" | "line"; size: number; width?: number }

export interface Action {
  id: string;
  name: string;
  group: Group;
  cost: Cost;
  kind: "attack" | "save" | "heal" | "flag" | "note";
  toHit?: number;
  reach?: number;
  range?: number;
  longRange?: number;
  damage?: Damage[];
  heal?: string;
  save?: { ability: Ability; dc: number; half: boolean };
  area?: Area;
  /** Buff ids or names applied on a hit or a failed save. */
  statuses?: string[];
  level?: number;
  /** Extra dice per slot level above the spell's own. */
  upcast?: string;
  concentration?: boolean;
  school?: string;
  english?: string;
  /** Turn flag set by common actions. */
  flag?: "dash" | "dodge" | "disengage" | "hide";
  desc?: string;
  /** Inventory row spent by using the action. */
  stock?: string;
}

/** A trap, terrain effect or damage preset: strikes without an acting creature. */
export interface Hazard {
  name: string;
  damage: Damage[];
  save?: { ability: Ability; dc: number; half: boolean };
  toHit?: number;
  statuses?: string[];
}

export interface Turn {
  moved: number;
  action?: boolean;
  bonus?: boolean;
  reaction?: boolean;
  /** Weapon attacks left from the attack action already taken. */
  attacks?: number;
  dash?: boolean;
  dodge?: boolean;
  disengage?: boolean;
  hide?: boolean;
}

export interface Status { id: string; name: string; color: string; rounds?: number }

export interface Unit {
  id: string;
  name: string;
  item: Item;
  image: string;
  side: "party" | "foe";
  hp: number | null;
  maxHp: number;
  tempHp: number;
  ac: number;
  speed: number;
  /** Footprint in cells. */
  size: number;
  center: { x: number; y: number };
  abilities: Record<Ability, number>;
  saves: Record<Ability, number>;
  resist: string[];
  immune: string[];
  vulnerable: string[];
  statuses: Status[];
  actions: Action[];
  /** Weapon attacks per attack action. */
  attacks: number;
  turn: Turn;
  /** Spell save DC. */
  dc: number;
  perception: number;
  cardId?: string;
  card?: any;
  secret: boolean;
  skills: Record<string, number>;
  load: { weight: number; max: number; str: number } | null;
}

export interface LogEntry {
  id: string;
  ts: number;
  gm: boolean;
  kind: "attack" | "save" | "heal" | "move" | "roll" | "turn" | "hp" | "note" | "item" | "status" | "state" | "undo";
  text: string;
  detail?: string;
  /** Entry this row restores ("state") or reverts ("undo"). */
  of?: string;
  undo?: Undo[];
}

export interface Undo { id: string; metadata: Record<string, unknown>; position?: { x: number; y: number } }

export type Op =
  | { kind: "damage"; id: string; amount: number }
  | { kind: "heal"; id: string; amount: number }
  | { kind: "temp"; id: string; amount: number }
  | { kind: "status"; id: string; add?: string[]; remove?: string[]; rounds?: number }
  | { kind: "turn"; id: string; patch: Partial<Turn> }
  /** Counts timed statuses down by one round. */
  | { kind: "tick"; id: string }
  | { kind: "slot"; id: string; level: number; current: number; max: number };

export interface Commit { ops: Op[]; entry: LogEntry; undo?: Undo[]; /** Trap markers to show to everyone. */ reveal?: string[] }

export const ASK_MS = 30_000;
export interface Ask {
  id: string;
  /** Player id, or "gm". */
  to: string;
  unit: string;
  image: string;
  text: string;
  options: { id: string; name: string; note: string }[];
  until: number;
  decline: string;
}
export interface HurtRow { id: string; damage: { type: string; amount: number }[]; statuses?: string[] }
export type Command =
  | { kind: "aim"; unitId: string; action: Action; level?: number }
  | { kind: "cancel" }
  | { kind: "tip"; tip: Tip | null }
  /** Saves the bar width after a drag, or changes the number of rows. */
  | { kind: "size"; width?: number; rows?: number }
  | { kind: "tool" }
  | { kind: "end-turn" }
  | { kind: "answer"; id: string; option: string | null }
  | { kind: "hurt"; name: string; rows: HurtRow[] }
  | { kind: "turn"; unitId: string; patch: Partial<Turn> }
  | { kind: "undo"; ids: string[] }
  | { kind: "say"; text: string; gm: boolean }
  | { kind: "panel"; panel: "bag" | "log" | "rules" | "damage" | "check" | "spells" | "master" }
  /** Records something a panel already did. */
  | { kind: "note"; as: LogEntry["kind"]; text: string; gm?: boolean }
  /** Rolls a check for creatures the sender controls. */
  | { kind: "check"; ids: string[]; check: string; advantage: "adv" | "dis" | "none"; bonus: string; dc: number | null; secret: boolean }
  /** Asks the owners of these creatures to roll. */
  | { kind: "call"; ids: string[]; check: string; advantage: "adv" | "dis" | "none"; bonus: string; dc: number | null; secret: boolean }
  /** Changes the GM makes by hand. */
  | { kind: "grant"; ops: Op[]; text: string; as: LogEntry["kind"] };
export interface Sheet { name: string; image: string; note: string; hp: number | null; maxHp: number; tempHp: number; abilities: Record<Ability, number>; saves: Record<Ability, number>; facts: [string, string][]; statuses: Status[] }
/** Hover card above the bar; x is the pointed slot's center in bar pixels. */
export type Tip = { x: number } & ({ action: Action; level?: number; why?: string } | { sheet: Sheet });
export interface Target { name: string; image?: string; hp?: number | null; maxHp?: number; text: string; bad: boolean }
export interface BarState { unitId: string | null; aim: string | null; level: number | null; target: Target | null; /** Feet the previewed move costs. */ move: number | null; inCombat: boolean; activeId: string | null; tool: boolean; waiting: boolean; asks: Ask[] }
