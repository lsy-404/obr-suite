import type { ComponentChildren, RefObject } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import type { Stock } from "../../workbench/inventory-model";
import { Art } from "./art";
import { itemGlyph } from "./glyph-map";
import { Glyph, Icon } from "./icons";
import { allItems, search, type Found } from "./library";
import { send } from "./page";

type Panel = "bag" | "log" | "damage" | "check" | "spells" | "master";
export const Head = ({ title, panel, handle, children }: { title: string; panel: Panel; handle: RefObject<HTMLElement>; children?: ComponentChildren }) =>
  <header class="head" ref={handle}><h1 class="serif">{title}</h1><div class="acts" onPointerDown={e => e.stopPropagation()}>{children}<button class="icon" title="关闭" aria-label="关闭" onClick={() => send({ kind: "panel", panel })}><Icon name="close" /></button></div></header>;

export function Stepper({ value, min = 0, max = 99999, label, onChange }: { value: number; min?: number; max?: number; label: string; onChange: (n: number) => void }) {
  const set = (n: number) => onChange(Math.max(min, Math.min(max, Math.trunc(n) || 0)));
  return <span class="stepper"><button aria-label={`${label}减一`} disabled={value <= min} onClick={() => set(value - 1)}>−</button><input inputMode="numeric" aria-label={label} value={value} onFocus={e => e.currentTarget.select()} onChange={e => { set(Number(e.currentTarget.value)); e.currentTarget.value = String(Math.max(min, Math.min(max, Math.trunc(Number(e.currentTarget.value)) || 0))); }} /><button aria-label={`${label}加一`} disabled={value >= max} onClick={() => set(value + 1)}>+</button></span>;
}

export const Choices = <T extends string>({ value, options, label, onChange }: { value: T; options: (readonly [T, string])[]; label: string; onChange: (v: T) => void }) =>
  <div class="choices-row" role="group" aria-label={label}>{options.map(([v, name]) => <button key={v} class={v === value ? "on" : ""} aria-pressed={v === value} onClick={() => onChange(v)}>{name}</button>)}</div>;

/** Loads a list the first time it is wanted. */
export function useLibrary(load: () => Promise<Found[]>) {
  const [rows, set] = useState<Found[] | null>(null), [error, setError] = useState(""), [wanted, want] = useState(false);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    setError("");
    load().then(r => live && set(r), e => { if (live) { setError(e instanceof Error ? e.message : "内容库读取失败"); want(false); } });
    return () => { live = false; };
  }, [wanted]);
  return { rows, error, want: () => want(true) };
}

export function stockOf(found: Found, quantity: number): Stock {
  const { referenceSources: _a, additionalSources: _b, otherSources: _c, entries, additionalEntries, ...raw } = found.raw;
  return {
    id: crypto.randomUUID(), kind: "item", name: found.name, quantity, slot: 0, revision: 1, unitWeight: Number(raw.weight) || 0,
    entry: { id: `${found.source}:item:${found.english}`, kind: "item", name: found.name, english: found.english, source: found.source, edition: /^X/.test(found.source) ? "2024" : "2014", packId: "catalog", revision: "1", entries: [...entries ?? [], ...additionalEntries ?? []], raw },
  };
}
export const plainStock = (name: string, quantity: number): Stock => ({
  id: crypto.randomUUID(), kind: "item", name, quantity, slot: 0, revision: 1, unitWeight: 0,
  entry: { id: `custom:item:${name}`, kind: "item", name, english: name, source: "CUSTOM", edition: "both", packId: "custom", revision: "1", entries: [], raw: { weight: 0 } },
});

/** Searches the content libraries for an item, or takes the typed name as it is. */
export function ItemFinder({ disabled, onPick }: { disabled?: boolean; onPick: (row: Stock) => void }) {
  const lib = useLibrary(allItems), [text, setText] = useState(""), [count, setCount] = useState(1);
  const hits = useMemo(() => lib.rows ? search(lib.rows, text) : [], [lib.rows, text]), name = text.trim();
  return <div class="finder">
    <div class="line"><input class="grow" placeholder="搜索物品，或输入自定义名称" aria-label="物品名称" value={text} onFocus={lib.want} onInput={e => { lib.want(); setText(e.currentTarget.value); }} /><Stepper label="数量" value={count} min={1} onChange={setCount} /></div>
    {name && <div class="hits scroll">
      {hits.map(h => <button key={h.source + h.english} disabled={disabled} onClick={() => onPick(stockOf(h, count))}><Art name={h.name} english={h.english} icon={itemGlyph(h.name)} color="#e6c88c" /><b>{h.name}</b><span>{h.raw.weight ? `${h.raw.weight} 磅` : ""}</span><small>{h.source}</small></button>)}
      {lib.error && <p class="error">{lib.error}</p>}
      <button disabled={disabled} onClick={() => onPick(plainStock(name.slice(0, 160), count))}><Glyph name="feather" color="#e6c88c" /><b>{name}</b><span>自定义</span></button>
    </div>}
  </div>;
}
