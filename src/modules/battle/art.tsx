import { useEffect, useState } from "preact/hooks";
import { Glyph } from "./icons";

const DB = "obr-suite/battle-art", STORE = "art", FIXED = [["疾走", "Dash"], ["撤离", "Disengage"], ["躲藏", "Hide"], ["推撞", "Shove"], ["跳跃", "Jump"], ["投掷", "Throw"], ["协助", "Help"], ["徒手打击", "Main Hand Attack Unarmed"]];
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

const MINOR = new Set(["of", "the", "and", "a", "s", "to", "or"]);
const words = (text: string) => text.replace(/['’]s?\b/g, "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(w => w && !MINOR.has(w));
interface Picture { words: Set<string>; joined: string; skill: boolean; blob: Blob }

async function pictures(files: File[]): Promise<Picture[]> {
  const out: Picture[] = [], add = (path: string, blob: Blob) => {
    const base = path.split("/").pop()!.replace(/\.\w+$/, ""), list = words(base);
    if (list.length) out.push({ words: new Set(list), joined: list.join(""), skill: /^(spell|action|passive|skill|shout|target|projectile|zone)/i.test(base), blob });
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
  if (!all.length) throw new Error("没有找到 PNG 或 WebP 图片");
  const [spells, items] = await Promise.all([allSpells(), allItems()]), byWord = new Map<string, Picture[]>();
  for (const p of all) for (const w of p.words) { const row = byWord.get(w); if (row) row.push(p); else byWord.set(w, [p]); }
  const pick = (english: string, skill: boolean) => {
    const want = words(english), joined = want.join("");
    if (!want.length) return null;
    const pool = (byWord.get(want[0]) ?? []).filter(p => p.skill === skill && want.every(w => p.words.has(w)));
    const near = pool.length ? pool : skill ? all.filter(p => p.skill && p.joined.endsWith(joined)) : [];
    return near.reduce<Picture | null>((best, p) => !best || p.words.size < best.words.size ? p : best, null);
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
