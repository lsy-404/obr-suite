import OBR from "@owlbear-rodeo/sdk";
import { assetUrl } from "../../asset-base";

export const EDITOR_MODAL = "com.obr-suite/cc-editor";
export const BUILDER_LOCK = "dnd-card-editor";
const DATABASE = "dnd-card-workspace";

/** Opens the card builder on a stored card, or on this browser's unfinished new card. */
export const openEditor = (to: { card?: string; itemId?: string } = {}): Promise<void> =>
  OBR.modal.open({ id: EDITOR_MODAL, url: `${assetUrl("cc-editor.html")}?${new URLSearchParams(to)}`, fullScreen: true, hidePaper: true });

type Json = Record<string, any>;
const list = (v: unknown): any[] => Array.isArray(v) ? v : [];
const LEVELS = "一二三四五六七八九", CASTING: Json = { 智力: "int", 感知: "wis", 魅力: "cha" };
const bridge = async (value: unknown): Promise<any> => (await import(/* @vite-ignore */ assetUrl("card-viewer/bridge.js"))).normalizeLegacyUpload(value);

/** The token tracker reads auto_resources, which the builder records as spell slots and named pools. */
function withResources(card: Json): Json {
  const slots = Object.entries<any>(card.spellcasting?.spell_slots ?? {}).map(([level, s]) => ({ id: `auto-spell-slot-${level}`, name: `${LEVELS[Number(level) - 1]}环法术位`, type: "count", current: s.current ?? s.max, max: s.max, icon: "spellbook" }));
  const pools = Object.entries<any>(card.web_resources ?? {}).filter(([id, r]) => r?.name && !r.unlimited && !/^(hit-die|spell-slot):/.test(id)).map(([id, r]) => ({ id, name: r.name, type: r.max > 12 ? "bar" : "count", current: r.current, max: r.max, icon: "starFour" }));
  return { ...card, auto_resources: [...slots, ...pools].filter(r => r.max > 0) };
}

/** Any sheet JSON, including the builder's own files, as a card this site stores. */
export async function readSheet(value: Json): Promise<Json> {
  const card = value.schema_version === "0.3" ? value : await bridge(value);
  return card.auto_resources ? card : withResources(card);
}

export const blankCard = (id: string): Json => {
  const now = new Date().toISOString();
  return {
    schemaVersion: 1, id, revision: 1, name: "", player: "", edition: "2024", createdAt: now, updatedAt: now,
    abilities: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, racialAbilityMode: "separate-v1", baseHp: 0,
    identity: { gender: "", alignment: "", age: "", description: "" }, selections: [], answers: {}, reviewed: [], notes: "",
    profile: { enabledSources: ["PHB", "XPHB"], optional: { feats: true, multiclass: false, legacy: false }, exceptions: {} },
    runtime: { hp: 0, tempHp: 0, inspiration: 0, resources: {} },
  };
};

export async function toBuilder(card: Json, id: string): Promise<Json> {
  let source = card;
  if (!card.dnd_card_web) {
    const inv = card.inventory ?? {}, casting = card.spellcasting, points = casting?.sorcery_points, wallet = inv.currency?.wallet ?? {};
    const items = [...list(inv.items), ...list(inv.wondrous_items), ...list(inv.consumables), ...list(inv.containers).flatMap(c => list(c?.items))].filter(i => i?.name);
    const pools = [...list(card.special_resources), ...points?.max ? [{ name: "术法点", ...points }] : []].filter(r => r?.name && r.max > 0);
    source = {
      ...card, meta: { ...card.meta, ruleset: String(card.meta?.ruleset).includes("2014") ? "2014" : "2024" }, inventory: { ...inv, items, coins: inv.coins ?? (Object.values(wallet).some(Number) ? wallet : { gp: inv.currency?.total_gp ?? 0 }) },
      web_resources: card.web_resources ?? Object.fromEntries(pools.map((r, i) => [`sheet:${i}`, { name: r.name, current: r.current ?? r.max, max: r.max, type: "count" }])),
      ...casting && { spellcasting: { ...casting, spellcasting_ability: CASTING[casting.spellcasting_ability] ?? casting.spellcasting_ability } },
    };
  }
  const native = (await bridge(source)).dnd_card_web;
  if (!card.dnd_card_web) Object.assign(native, { notes: card.background?.story ?? "", biography: { ...native.biography, ...Object.fromEntries([["hometown", card.identity], ["height", card.identity], ["weight", card.identity], ["traits", card.background], ["ideals", card.background], ["bonds", card.background], ["flaws", card.background]].map(([k, from]) => [k, String(from?.[k] ?? "")])) } });
  return { ...native, id };
}

/** Adds what the builder leaves out of its sheet export; fields it does not model stay as they were on the earlier sheet. */
export async function fromBuilder(native: Json, before: Json = {}): Promise<Json> {
  const card = await bridge({ format: "dnd-card-web", version: 1, character: native }), bio = native.biography ?? {}, { combat } = before;
  const pick = (...keys: string[]) => Object.fromEntries(keys.filter(k => bio[k]).map(k => [k, bio[k]])), words = (v: unknown) => String(v ?? "").split(/[,，、;；\n]+/).map(x => x.trim()).filter(Boolean);
  const hp = card.core_stats.hp;
  if (!before.core_stats && !hp.current) card.dnd_card_web.runtime.hp = hp.current = hp.max;
  return withResources({
    ...before, ...card,
    identity: { ...before.identity, ...card.identity, ...pick("hometown", "height", "weight"), languages: words(native.training?.languages), tool_proficiencies: words(native.training?.tools) },
    defenses: before.defenses ?? card.defenses, combat: { ...card.combat, armor: combat?.armor ?? null, shield: combat?.shield ?? null },
    spellcasting: { ...before.spellcasting, ...card.spellcasting }, background: { ...before.background, ...card.background, ...pick("traits", "ideals", "bonds", "flaws") },
  });
}

const settled = <T>(r: IDBRequest<T>): Promise<T> => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
/** Reads and rewrites the builder's card book, which it keeps in this browser. */
async function book<T>(change: (workspace: Json) => T, write: boolean): Promise<T> {
  const open = indexedDB.open(DATABASE);
  open.onupgradeneeded = () => { for (const name of ["documents", "cache"]) open.result.createObjectStore(name); };
  const db = await settled(open);
  try {
    const store = db.transaction("documents", write ? "readwrite" : "readonly").objectStore("documents");
    const workspace: Json = await settled(store.get("workspace")) ?? { schemaVersion: 1, characters: [], activeId: "", packs: [] }, result = change(workspace);
    if (write) await settled(store.put(workspace, "workspace"));
    return result;
  } finally { db.close(); }
}
export const readDraft = (id: string): Promise<Json | undefined> => book(w => w.characters.find((c: Json) => c.id === (id || w.activeId)), false);
export const openDraft = (card: Json, keep: boolean): Promise<void> => book(w => {
  const i = w.characters.findIndex((c: Json) => c.id === card.id);
  if (i < 0) w.characters.push(card); else if (!keep) w.characters[i] = card;
  w.activeId = card.id;
}, true);
export const dropDraft = (id: string): Promise<void> => book(w => { w.characters = w.characters.filter((c: Json) => c.id !== id); w.activeId = w.characters[0]?.id ?? ""; }, true);
