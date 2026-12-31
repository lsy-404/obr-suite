import { getLocalLang, getState } from "../../state";
import { selectContentLibraries } from "../../utils/contentLocale";

export interface Found { name: string; english: string; source: string; raw: any }
const files = new Map<string, Promise<any>>();
const read = (url: string): Promise<any> => {
  const old = files.get(url);
  if (old) return old;
  const data = fetch(url).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); });
  data.catch(() => files.delete(url));
  files.set(url, data);
  return data;
};
const roots = () => selectContentLibraries(getState().libraries ?? [], getLocalLang());

async function gather(paths: (base: string) => Promise<string[]>, keys: string[]): Promise<Found[]> {
  const sources = roots();
  if (!sources.length) throw new Error("设置里没有启用内容库");
  const sets = await Promise.allSettled(sources.map(async s => {
    const parts = await Promise.allSettled((await paths(s.base)).map(p => read(`${s.base}/data/${p}`)));
    return parts.flatMap(p => p.status === "fulfilled" ? keys.flatMap(k => p.value[k] ?? []) : []).filter((r: any) => r?.name && !s.disabledSources.has(String(r.source).toLowerCase()));
  }));
  const seen = new Map<string, Found>();
  for (const set of sets) if (set.status === "fulfilled") for (const r of set.value) {
    const id = `${String(r.ENG_name ?? r.name).toLowerCase()}|${r.source}`;
    if (!seen.has(id)) seen.set(id, { name: r.name, english: r.ENG_name ?? r.name, source: r.source, raw: r });
  }
  if (!seen.size) throw new Error("内容库没有返回数据");
  // 新版规则书排在同名旧版之前
  return [...seen.values()].sort((a, b) => Number(/^X/.test(b.source)) - Number(/^X/.test(a.source)));
}
export const allItems = () => gather(async () => ["items-base.json", "items.json"], ["baseitem", "item"]);
export const allSpells = () => gather(async base => Object.values(await read(`${base}/data/spells/index.json`)).map(f => `spells/${f}`), ["spell"]);

export function search(rows: Found[], text: string, limit = 40): Found[] {
  const q = text.trim().toLowerCase();
  if (!q) return [];
  const rank = (r: Found) => { const n = r.name.toLowerCase(), e = r.english.toLowerCase(); return n === q || e === q ? 0 : n.startsWith(q) || e.startsWith(q) ? 1 : n.includes(q) || e.includes(q) ? 2 : 9; };
  return rows.map(r => ({ r, k: rank(r) })).filter(v => v.k < 9).sort((a, b) => a.k - b.k || a.r.name.length - b.r.name.length).slice(0, limit).map(v => v.r);
}
