import { useEffect, useState } from "preact/hooks";
import { Glyph } from "./icons";

const DB = "obr-suite/battle-art", STORE = "art", FIXED = [["疾走", "Dash"], ["撤离", "Disengage"], ["躲藏", "Hide"], ["推撞", "Shove"], ["跳跃", "Jump"], ["投掷", "Throw"], ["协助", "Help"], ["徒手打击", "Unarmed Attack"]];
const changed = new BroadcastChannel(DB);

function open(): Promise<IDBDatabase> {
  return new Promise((done, fail) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => done(r.result);
    r.onerror = () => fail(r.error);
  });
}
const wait = <T,>(r: IDBRequest<T>) => new Promise<T>((done, fail) => { r.onsuccess = () => done(r.result); r.onerror = () => fail(r.error); });
const plain = (name: string) => name.replace(/[（(].*$/, "").trim().toLowerCase();

let names: Promise<Set<string>> | null = null;
const urls = new Map<string, Promise<string>>(), listeners = new Set<() => void>();
const known = () => names ??= open().then(async db => { const keys = await wait(db.transaction(STORE).objectStore(STORE).getAllKeys()); db.close(); return new Set(keys as string[]); }).catch(() => new Set<string>());
function refresh() {
  for (const url of urls.values()) void url.then(URL.revokeObjectURL);
  names = null; urls.clear(); listeners.forEach(f => f());
}
changed.onmessage = refresh;

async function find(name: string, english?: string): Promise<string | null> {
  const has = await known(), key = [plain(name), plain(english ?? "")].find(k => k && has.has(k));
  if (!key) return null;
  if (!urls.has(key)) urls.set(key, open().then(async db => { const blob = await wait(db.transaction(STORE).objectStore(STORE).get(key)); db.close(); return URL.createObjectURL(blob as Blob); }));
  return urls.get(key)!;
}

/** A picture from the icon pack on this device, or the built-in glyph. */
export function Art({ name, english, icon, color }: { name: string; english?: string; icon: string; color?: string }) {
  const [url, set] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const read = () => void find(name, english).then(u => live && set(u), () => {});
    read(); listeners.add(read);
    return () => { live = false; listeners.delete(read); };
  }, [name, english]);
  return url ? <img class="art" src={url} alt="" draggable={false} /> : <Glyph name={icon} color={color} />;
}
export const artCount = async () => (await known()).size;

const MINOR = new Set(["of", "the", "and", "a", "to", "or"]);
const words = (text: string) => text.replace(/['’]/g, "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(w => w && !MINOR.has(w));
/** File name split at underscores, without its type, school, set and variant tags. */
interface Picture { parts: string[][]; flat: string[]; joined: string; skill: boolean; spell: boolean; base: string; blob: Blob }

function picture(base: string, blob: Blob): Picture | null {
  const skill = /^(spell|action|passive|skill|shout|target|projectile|zone)/i.test(base);
  // 卷轴、箭矢、机关和门的文件名里带有别的物品或法术的名字
  if (!skill && (!/^(Items?|Generated)_/.test(base) || /_(SCROLL|ARR|PUZ|DOOR)_/.test(base))) return null;
  const tail = skill ? base.replace(/^[A-Za-z]+_((Abjura|Conjura|Divina|Evoca|Transmuta)tion_|(Enchant|Necro)(ment|mancy)_|Illusion_)?/, "").split("_") : base.split("_").slice(1).filter(p => !/^([A-Z0-9-]+|[a-z])$/.test(p));
  const parts = tail.map(words).filter(p => p.length), flat = parts.flat();
  return flat.length ? { parts, flat, joined: flat.join(""), skill, spell: /^spell_/i.test(base), base, blob } : null;
}

/** How far a picture is from a name; lower is closer, 9 is unrelated. */
function distance(p: Picture, want: string[], key: string): number {
  const same = (list?: string[]) => list?.join("") === key, last = same(p.parts[p.parts.length - 1]), length = p.flat.length / 100;
  const rank = p.skill ? p.spell ? 0 : 1 : /_(MAG|QUEST|UNI|DLC|DEC|Magic)(_|$)/.test(p.base) ? 1 : 0;
  if (p.joined === key) return rank;
  if (p.spell) return p.flat.some((_, i) => same(p.flat.slice(0, i))) ? 2 + length : 9;
  if (p.skill) return last || want.length > 1 && p.flat.some((_, i) => same(p.flat.slice(i))) ? 3 + length : 9;
  if (want.length > 1 && p.flat.length === want.length && want.every(w => p.flat.includes(w))) return rank + 0.5;
  if (/_COINS_/.test(p.base)) return same(p.parts[0]) ? 1 + p.base.length / 100 : 9;
  return last && !p.base.startsWith("Generated") && p.flat.length - want.length < 3 && !/^(gold|silver|copper)$/.test(key) ? 3 + rank + length : 9;
}

async function pictures(files: File[]): Promise<Picture[]> {
  const out: Picture[] = [], add = (path: string, blob: Blob) => {
    const p = picture(path.split("/").pop()!.replace(/\.\w+$/, ""), blob);
    if (p) out.push(p);
  };
  for (const file of files) {
    if (/\.zip$/i.test(file.name)) {
      const { unzip } = await import("fflate"), entries = await new Promise<Record<string, Uint8Array>>(async (done, fail) => unzip(new Uint8Array(await file.arrayBuffer()), { filter: f => /\.(webp|png)$/i.test(f.name) }, (e, data) => e ? fail(e) : done(data)));
      for (const [path, bytes] of Object.entries(entries)) add(path, new Blob([bytes as BlobPart], { type: /webp$/i.test(path) ? "image/webp" : "image/png" }));
    } else if (/\.(webp|png)$/i.test(file.name)) add(file.name, file);
  }
  return out;
}

/** Matches pictures to spells, items and basic actions by name and keeps them in this browser. */
export async function importArt(files: File[]): Promise<number> {
  const { allItems, allSpells } = await import("./library"), all = await pictures(files);
  if (!all.length) throw new Error("没有找到能识别的图标");
  const [spells, items] = await Promise.all([allSpells(), allItems()]);
  const pick = (english: string, skill: boolean) => {
    // BG3 的法术名多半省去施法者名，护甲名省去 Armor
    const text = english.replace(/\(.*$/, ""), short = text.replace(skill ? /^\S+['’]s?\s+/ : /\s+armor$/i, "");
    for (const want of [words(text), words(short)]) {
      const key = want.join("");
      let best: Picture | null = null, low = 9;
      if (key) for (const p of all) if (p.skill === skill) { const d = distance(p, want, key); if (d < low) { best = p; low = d; } }
      if (best) return best;
    }
    return null;
  };
  const found = new Map<string, Blob>(), put = (zh: string, en: string, skill: boolean) => { const p = pick(en, skill); if (p) for (const k of [plain(zh), plain(en)]) if (!found.has(k)) found.set(k, p.blob); };
  for (const [zh, en] of FIXED) put(zh, en, true);
  for (const s of spells) put(s.name, s.english, true);
  for (const i of items) put(i.name, i.english, false);
  const db = await open(), tx = db.transaction(STORE, "readwrite"), store = tx.objectStore(STORE);
  for (const [k, blob] of found) store.put(blob, k);
  await new Promise<void>((done, fail) => { tx.oncomplete = () => done(); tx.onerror = tx.onabort = () => fail(tx.error); });
  db.close(); refresh(); changed.postMessage(0);
  return found.size;
}
export async function clearArt(): Promise<void> {
  const db = await open();
  await wait(db.transaction(STORE, "readwrite").objectStore(STORE).clear());
  db.close(); refresh(); changed.postMessage(0);
}
