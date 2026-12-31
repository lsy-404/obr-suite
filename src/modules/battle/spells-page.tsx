import OBR from "@owlbear-rodeo/sdk";
import { render } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { BC_ACCOUNT_CHANGED, cloudSession, roomLinked } from "../../cloud";
import { startSceneSync } from "../../state";
import { bindPanelDrag } from "../../utils/panelDrag";
import { PANEL_IDS } from "../../utils/panelLayout";
import { openAccount } from "../account";
import { damageType } from "./actions";
import { editCard } from "./bags";
import { Art } from "./art";
import { actionGlyph } from "./glyph-map";
import { Icon } from "./icons";
import { allSpells, search } from "./library";
import { send, useBarState, useReady, useUnit } from "./page";
import { Head, useLibrary } from "./parts";
import { capacity, describe, forget, learn, metaOf, readBook, setReady, type BookSpell } from "./spellbook";
import "./bar.css";

const RANK = ["戏法", "一环", "二环", "三环", "四环", "五环", "六环", "七环", "八环", "九环"];
type Shown = Pick<BookSpell, "name" | "level" | "desc" | "meta">;
const art = (s: Shown) => actionGlyph({ id: "", name: s.name, group: "spell", cost: "action", kind: "note", school: s.meta?.school, english: s.meta?.english, damage: [/(\S{2})伤害/.exec(s.desc)?.[1] ?? ""].map(t => ({ dice: "", type: damageType(t) })) });
function Spells() {
  useEffect(startSceneSync, []);
  const state = useBarState(), unit = useUnit(state?.unitId ?? null)?.unit, head = useRef<HTMLElement>(null), lib = useLibrary(allSpells);
  const [linked, setLinked] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(""), [text, setText] = useState(""), [level, setLevel] = useState(-1), [focus, setFocus] = useState<Shown | null>(null);
  useEffect(() => bindPanelDrag(head.current!, PANEL_IDS.battleSpells), []);
  useEffect(() => {
    const check = () => void roomLinked().then(setLinked);
    check();
    const offs = [OBR.broadcast.onMessage(BC_ACCOUNT_CHANGED, check), OBR.room.onMetadataChange(check)];
    return () => offs.forEach(off => off());
  }, []);
  const card = unit?.card, book = useMemo(() => readBook(card), [card]), names = new Set(book.map(s => s.name)), cap = capacity(card), ready = book.filter(s => s.ready && s.level).length;
  const hits = useMemo(() => {
    const rows = (lib.rows ?? []).filter(r => level < 0 || Number(r.raw.level) === level);
    return text.trim() ? search(rows, text) : level < 0 ? [] : rows.slice(0, 80);
  }, [lib.rows, text, level]);
  const edit = async (change: (doc: any) => void, note: string) => {
    if (!unit?.cardId) return;
    setBusy(true);
    try { await editCard(unit.cardId, doc => { change(doc); return doc; }); setError(""); send({ kind: "note", as: "item", text: `${unit.name} ${note}` }); }
    catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  const locked = busy || !linked, tile = (s: Shown) => { const [icon, color] = art(s); return <span class="tile" style={{ "--c": color } as any}><Art name={s.name} english={s.meta?.english} icon={icon} color={color} /></span>; };
  const watch = (s: Shown) => ({ onPointerEnter: () => setFocus(s), onFocusCapture: () => setFocus(s) });
  return <div class="panel col">
    <Head title="法表" panel="spells" handle={head}>{!linked && <button class="btn" onClick={openAccount}>{cloudSession() ? "等待房主登录" : "登录后可更换"}</button>}</Head>
    {error && <div class="error" role="alert">{error}</div>}
    {!card ? <div class="empty">选中绑定了角色卡的棋子</div> : <div class="codex">
      <section><h2 class="serif">已掌握<small>预备 {ready}{cap ? `/${cap}` : ""}</small></h2><div class="scroll">{RANK.map((name, l) => { const rows = book.filter(s => s.level === l); return rows.length > 0 && <div key={l} class="rank"><h3 class="serif">{name}</h3>{rows.map(s => <div key={s.key} class={`spell${s.ready ? " ready" : ""}`} {...watch(s)}>
        <button class="take" disabled={locked} aria-pressed={s.ready} title={s.ready ? "取消预备" : "预备"} onClick={() => void edit(doc => setReady(doc, s.key, !s.ready), `${s.ready ? "取消预备" : "预备"} ${s.name}`)}>{tile(s)}<b>{s.name}</b></button>
        <button class="icon" disabled={locked} title="从法表移除" aria-label={`移除${s.name}`} onClick={() => void edit(doc => forget(doc, s.key), `从法表移除 ${s.name}`)}><Icon name="close" /></button></div>)}</div>; })}</div></section>
      <section><div class="line"><input class="grow" type="search" placeholder="搜索法术" aria-label="搜索法术" value={text} onFocus={lib.want} onInput={e => { lib.want(); setText(e.currentTarget.value); }} /><select aria-label="环阶" value={level} onChange={e => { lib.want(); setLevel(Number(e.currentTarget.value)); }}><option value={-1}>全部环阶</option>{RANK.map((r, i) => <option key={i} value={i}>{r}</option>)}</select></div>
        {lib.error && <p class="error">{lib.error}</p>}
        <div class="scroll">{hits.map(h => { const s: Shown = { name: h.name, level: Number(h.raw.level) || 0, desc: describe(h.raw), meta: metaOf(h.raw) }; return <div key={h.source + h.english} class="spell" {...watch(s)}><button class="take" disabled={locked || names.has(h.name)} title="加入法表" onClick={() => void edit(doc => learn(doc, h), `学会 ${h.name}`)}>{tile(s)}<b>{h.name}</b><small>{h.source}</small></button></div>; })}</div></section>
    </div>}
    <div class="detail">{focus ? <div class="about"><b class="serif">{focus.name}</b><em>{[RANK[focus.level], focus.meta?.school, focus.meta?.casting_time, focus.meta?.range, focus.meta?.concentration && "专注"].filter(Boolean).join(" · ")}</em><p class="scroll">{focus.desc}</p></div> : <span />}</div>
  </div>;
}
const App = () => useReady() ? <Spells /> : null;
render(<App />, document.getElementById("root")!);
