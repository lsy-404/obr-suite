import OBR, { type Item, type Player } from "@owlbear-rodeo/sdk";
import { CLOUD_ORIGIN } from "../../cloud";
import { bubblesFromItem, BUBBLES_NAME_KEY, CC_BIND_KEY } from "../hpBar/target";
import { readResources } from "../resourceTracker/storage";
import type { Resource } from "../resourceTracker/types";
import { DEFAULT_BUFFS, SCENE_BUFF_CATALOG_KEY, STATUS_BUFFS_KEY, STATUS_BUFF_ROUNDS_KEY } from "../statusTracker/types";
import { attacksPerAction, cardActions, cardDefenses, commonActions, monsterActions, monsterDefenses, monsterSpellDc } from "./actions";
import { footprint } from "./geometry";
import { ABILITIES, TURN_KEY, type Ability, type Status, type Turn, type Unit } from "./types";
import type { Rules } from "./rules";
import { skillsOf } from "./checks";
import { carried } from "./gear";

const SLUG_KEY = "com.bestiary/slug", MONSTERS_KEY = "com.bestiary/monsters";

const cards = new Map<string, { at: number; data: Promise<any> }>();
export const cardRoom = () => (OBR.room.id || "default").replace(/[^a-zA-Z0-9_-]/g, "_");
export function loadCard(id: string, fresh = false): Promise<any> {
  const old = cards.get(id);
  if (old && !fresh && Date.now() - old.at < 60_000) return old.data;
  const data = fetch(`${CLOUD_ORIGIN}/characters/${encodeURIComponent(cardRoom())}/${encodeURIComponent(id)}/data.json`, { cache: "no-store" })
    .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); });
  data.catch(() => { if (cards.get(id)?.data === data) cards.delete(id); });
  cards.set(id, { at: Date.now(), data });
  return data;
}

export interface World { dpi: number; metadata: Record<string, any>; players: Set<string> }
export async function readWorld(): Promise<World> {
  const [dpi, metadata, party, role, me] = await Promise.all([OBR.scene.grid.getDpi(), OBR.scene.getMetadata(), OBR.party.getPlayers(), OBR.player.getRole(), OBR.player.getId()]);
  return { dpi, metadata, players: new Set([...party.filter((p: Player) => p.role === "PLAYER").map(p => p.id), ...(role === "PLAYER" ? [me] : [])]) };
}

const plainName = (name: string) => name.replace(/[^\p{L}\p{N}\s()（）·-]/gu, "").trim();

export function catalog(world: World, rules: Rules): Map<string, Status> {
  const scene = world.metadata[SCENE_BUFF_CATALOG_KEY];
  const rows = [...DEFAULT_BUFFS, ...rules.statuses, ...(Array.isArray(scene) ? scene : Array.isArray(scene?.buffs) ? scene.buffs : [])];
  return new Map(rows.filter(b => typeof b?.id === "string").map(b => [b.id, { id: b.id, name: plainName(String(b.name ?? b.id)), color: b.color ?? "#888888", rounds: b.rounds }]));
}

export function statusId(value: string, world: World, rules: Rules): string {
  const all = catalog(world, rules);
  return all.has(value) ? value : [...all.values()].find(s => s.name === value)?.id ?? value;
}

const score = (v: unknown) => Number.isFinite(Number(v)) && v != null ? Number(v) : 10;
export const modifier = (value: number) => Math.floor((value - 10) / 2);

export const isUnit = (item: Item) => item.type === "IMAGE" && (item.layer === "CHARACTER" || item.layer === "MOUNT");

export async function loadUnit(item: Item, world: World, rules: Rules): Promise<Unit> {
  const meta = item.metadata as Record<string, any>, stats = bubblesFromItem(item), cardId = typeof meta[CC_BIND_KEY] === "string" ? meta[CC_BIND_KEY] : undefined;
  const raw = world.metadata[MONSTERS_KEY]?.[meta[SLUG_KEY]], card = cardId ? await loadCard(cardId).catch(() => null) : null;
  const known = catalog(world, rules), rounds = meta[STATUS_BUFF_ROUNDS_KEY] ?? {};
  const abilities = Object.fromEntries(ABILITIES.map(a => [a, score(card ? card.abilities?.[a]?.total : raw?.[a])])) as Record<Ability, number>;
  const saves = Object.fromEntries(ABILITIES.map(a => {
    const own = card ? card.abilities?.[a]?.save?.bonus : raw?.save?.[a] && Number(String(raw.save[a]).replace(/\s/g, ""));
    return [a, Number.isFinite(own) ? own : modifier(abilities[a])];
  })) as Record<Ability, number>;
  const load = card ? carried(card) : null;
  const walk = raw?.speed?.walk, hp = stats.health ?? card?.core_stats?.hp?.current ?? raw?.hp?.average ?? null, turn = meta[TURN_KEY] as Turn | undefined;
  return {
    id: item.id, item, ...footprint(item, world.dpi), image: (item as any).image?.url ?? "",
    name: String(card?.identity?.character_name || meta[BUBBLES_NAME_KEY] || raw?.name || (item as any).text?.plainText || item.name),
    side: cardId || world.players.has(item.createdUserId) ? "party" : "foe",
    hp, maxHp: stats["max health"] ?? card?.core_stats?.hp?.max ?? raw?.hp?.average ?? hp ?? 0, tempHp: stats["temporary health"] ?? 0,
    ac: stats["armor class"] ?? card?.core_stats?.ac ?? 10,
    speed: Math.min(load && load.weight > load.max ? 5 : Infinity, Number(card?.core_stats?.speed) || Number(typeof walk === "object" ? walk?.number : walk) || 30),
    abilities, saves, ...(card ? cardDefenses(card) : monsterDefenses(raw)),
    statuses: (Array.isArray(meta[STATUS_BUFFS_KEY]) ? meta[STATUS_BUFFS_KEY] as string[] : []).map(id => ({ ...(known.get(id) ?? { id, name: plainName(id), color: "#888888" }), rounds: Number(rounds[id]) || undefined })),
    actions: [...(card ? cardActions(card) : monsterActions(raw)), ...commonActions, ...rules.actions],
    attacks: attacksPerAction(card, raw), turn: { moved: 0, ...(turn && typeof turn === "object" ? turn : {}) },
    dc: Number(card?.spellcasting?.save_dc) || monsterSpellDc(raw) || 10, perception: (Number(card?.core_stats?.passive_perception ?? raw?.passive) || 10 + modifier(abilities.wis)) - 10, cardId, card, secret: !item.visible || !!stats.hide, skills: skillsOf(card, raw, abilities), load,
  };
}

export async function loadUnits(items: Item[], world: World, rules: Rules): Promise<Unit[]> {
  return Promise.all(items.filter(isUnit).map(i => loadUnit(i, world, rules)));
}

export interface Slot { level: number; current: number; max: number; id: string | null }
export function slotResource(resources: Resource[], level: number): Resource | undefined {
  return resources.find(r => r.id === `spell-slot:${level}`) ?? resources.find(r => r.id === `auto-spell-slot-${level}`)
    ?? resources.find(r => new RegExp(`^${level}\\s*环|^${"一二三四五六七八九"[level - 1]}环|level ${level} (spell )?slots?`, "i").test(r.name));
}
export function slots(unit: Unit): Slot[] {
  const resources = readResources(unit.item), spec = unit.card?.spellcasting?.spell_slots ?? {};
  return Array.from({ length: 9 }, (_, i) => i + 1).flatMap(level => {
    const held = slotResource(resources, level), max = held?.max ?? (Number(spec[level]?.max) || 0);
    return max > 0 ? [{ level, max, current: held?.current ?? (Number.isFinite(spec[level]?.current) && spec[level].current !== null ? Number(spec[level].current) : max), id: held?.id ?? null }] : [];
  });
}
