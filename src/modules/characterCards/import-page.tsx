import OBR, { type Item, type Player } from "@owlbear-rodeo/sdk";
import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { assetUrl } from "../../asset-base";
import { Glyph, Icon } from "../battle/icons";
import { useReady } from "../battle/page";
import { Choices } from "../battle/parts";
import { readBook } from "../battle/spellbook";
import { ABILITIES } from "../battle/types";
import { isUnit } from "../battle/unit";
import "../battle/battle.css";
import { dropDraft, openEditor } from "./builder";
import { CARD_LIST, type DirectoryCard } from "./directory";
import { droppedFiles, IMPORT_MODAL, readFile, readText } from "./importer";
import { CARD_BINDING, nativeCardOwners } from "./native-owner";
import { saveCard } from "./save";
import "./import.css";

interface Draft { key: string; card: any; name: string; token: string; owner: string; replace: string; error?: string }
interface Room { gm: boolean; me: string; myName: string; tokens: Item[]; cards: DirectoryCard[]; players: Player[] }

const params = new URLSearchParams(location.search), fixed = params.get("card") ?? "";
const list = (v: unknown): any[] => Array.isArray(v) ? v : [];
const ABILITY = { str: "力量", dex: "敏捷", con: "体质", int: "智力", wis: "感知", cha: "魅力" } as Record<string, string>;
const signed = (v: unknown) => v == null || !Number.isFinite(Number(v)) ? "—" : `${Number(v) < 0 ? "−" : "+"}${Math.abs(Number(v))}`;
const plain = (v: unknown) => String(v ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const tokenName = (i: Item) => String((i as any).text?.plainText || i.name);
const imageOf = (i?: Item) => (i as any)?.image?.url as string | undefined;
const why = (e: unknown) => e instanceof Error ? e.message : String(e);
const close = () => void OBR.modal.close(IMPORT_MODAL);

async function readRoom(): Promise<Room> {
  const [role, me, myName, items, meta, party] = await Promise.all([OBR.player.getRole(), OBR.player.getId(), OBR.player.getName(), OBR.scene.items.getItems(isUnit), OBR.scene.getMetadata(), OBR.party.getPlayers()]);
  const gm = role === "GM";
  return { gm, me, myName, tokens: gm ? items : items.filter(i => i.createdUserId === me), cards: list(meta[CARD_LIST]), players: party.filter(p => p.role === "PLAYER") };
}

const classLine = (card: any) => list(card.classes).filter(c => c?.name).map(c => [c.name, c.subclass && `（${c.subclass}）`, c.level && ` ${c.level}`].filter(Boolean).join("")).join(" / ");

function place(card: any, name: string, room: Room, taken: string[]): Draft {
  const writable = (c: DirectoryCard) => room.gm || nativeCardOwners(room.tokens, c.id).includes(room.me);
  const replace = fixed || room.cards.find(c => plain(c.name) === plain(name) && plain(name) && writable(c))?.id || "";
  const free = room.tokens.filter(t => !taken.includes(t.id)), target = plain(name);
  const token = free.find(t => replace && t.metadata[CARD_BINDING] === replace) ?? free.find(t => t.id === params.get("itemId"))
    ?? (fixed || !target ? undefined : free.find(t => plain(tokenName(t)) === target) ?? free.find(t => { const n = plain(tokenName(t)); return n.length > 1 && (target.includes(n) || n.includes(target)); }));
  return { key: crypto.randomUUID(), card, name, token: token?.id ?? "", owner: ownerOf(token, room), replace };
}
const ownerOf = (token: Item | undefined, room: Room) => room.players.some(p => p.id === token?.createdUserId) ? token!.createdUserId : "";

async function save({ card: sheet, name, replace, token, owner }: Draft): Promise<void> {
  const title = name.trim(), web = sheet.dnd_card_web, card = { ...sheet, identity: { ...sheet.identity, character_name: title }, ...web && { dnd_card_web: { ...web, id: crypto.randomUUID(), name: title } } };
  await saveCard(card, { replace, token, owner });
  if (String(web?.id).startsWith("draft:")) await dropDraft(web.id);
}

function Names({ label, rows }: { label: string; rows: any[] }) {
  const names = rows.map(r => r?.name).filter(Boolean);
  return names.length ? <p><b>{label} {names.length}</b><span title={names.join("、")}>{names.join("、")}</span></p> : null;
}
const Bust = ({ src }: { src?: string }) => src ? <img class="bust" src={src} alt="" /> : <svg class="bust" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a4.500 4.500 0 1 0 0 9 4.500 4.500 0 0 0 0-9zM3 21c0-5 4-7 9-7s9 2 9 7z" /></svg>;

function Sheet({ draft, room, taken, onChange }: { draft: Draft; room: Room; taken: string[]; onChange: (patch: Partial<Draft>) => void }) {
  const { card } = draft, stats = card.core_stats ?? {}, hp = stats.hp?.max ?? stats.hp?.current, token = room.tokens.find(t => t.id === draft.token);
  const same = room.cards.find(c => c.id === draft.replace) ?? room.cards.find(c => plain(c.name) === plain(draft.name) && plain(draft.name)), race = card.identity?.race;
  const items = [...list(card.inventory?.items), ...list(card.inventory?.wondrous_items), ...list(card.inventory?.consumables), ...list(card.inventory?.containers).flatMap(c => list(c?.items))];
  const mine = same && (room.gm || nativeCardOwners(room.tokens, same.id).includes(room.me));
  return <div class="sheet scroll">
    <header><Bust src={imageOf(token)} /><input class="serif" aria-label="角色名" placeholder="角色名" value={draft.name} onInput={e => onChange({ name: e.currentTarget.value })} /><p>{[typeof race === "string" ? race : race?.subrace || race?.name, classLine(card)].filter(Boolean).join("，")}</p></header>
    <div class="vitals">{([["生命", hp], ["护甲", stats.ac], ["先攻", stats.initiative == null ? null : signed(stats.initiative)], ["速度", stats.speed], ["被动察觉", stats.passive_perception]] as const).map(([name, value]) => <div key={name} class={value == null ? "none" : ""}><b class="serif">{value ?? "未读到"}</b><span>{name}</span></div>)}</div>
    <div class="scores">{ABILITIES.map(a => { const v = card.abilities?.[a] ?? {}; return <div key={a} class={v.save?.proficient ? "trained" : ""}><span>{ABILITY[a]}</span><b class="serif">{v.total ?? "—"}</b><small>{signed(v.modifier)}</small></div>; })}</div>
    <div class="lists"><Names label="武器" rows={list(card.combat?.weapons)} /><Names label="法术" rows={readBook(card)} /><Names label="特性" rows={Object.values(card.features ?? {}).flatMap(list)} /><Names label="物品" rows={items} /></div>
    <div class="assign">
      {!fixed && !!room.tokens.length && <div class="line"><b>棋子</b><div class="faces">{room.tokens.map(t => <button key={t.id} class={t.id === draft.token ? "on" : ""} disabled={taken.includes(t.id)} aria-pressed={t.id === draft.token} title={tokenName(t)} aria-label={tokenName(t)} onClick={() => onChange(t.id === draft.token ? { token: "", owner: "" } : { token: t.id, owner: ownerOf(t, room) })}><img src={imageOf(t)} alt="" /></button>)}</div></div>}
      {room.gm && token && !!room.players.length && <div class="line"><b>玩家</b><select aria-label="玩家" value={draft.owner} onChange={e => onChange({ owner: e.currentTarget.value })}><option value="">不分配</option>{room.players.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>}
      {!fixed && mine && <div class="line"><b>同名卡</b><Choices label="同名卡" value={draft.replace ? "replace" : "new"} options={[["replace", "更新"], ["new", "另存"]]} onChange={v => onChange({ replace: v === "replace" ? same.id : "" })} /></div>}
    </div>
  </div>;
}

function Importer() {
  const [room, setRoom] = useState<Room | null>(null), [drafts, setDrafts] = useState<Draft[]>([]), [shown, show] = useState(""), [text, setText] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false), [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null), live = useRef({ room, drafts }), take = useRef<(jobs: [string, () => Promise<any>][]) => void>(() => {});
  live.current = { room, drafts };
  const change = (key: string, patch: Partial<Draft>) => setDrafts(rows => rows.map(d => d.key === key ? { ...d, ...patch } : d));

  take.current = async jobs => {
    setBusy(true); setError("");
    const failed: string[] = [], room = await readRoom(), rows = fixed ? [] : [...live.current.drafts];
    setRoom(room);
    for (const [name, read] of fixed ? jobs.slice(0, 1) : jobs) try {
      const card = await read();
      rows.push(place(card, String(card.identity?.character_name || card.identity?.display_name || name), room, rows.map(d => d.token)));
    } catch (e) { failed.push(name ? `${name}：${why(e)}` : why(e)); }
    setDrafts(rows); setError(failed.join("\n")); setBusy(false);
    if (rows.length > live.current.drafts.length || fixed) show(rows[rows.length - 1]?.key ?? "");
  };
  const files = (rows: Iterable<File>) => take.current([...rows].map(f => [f.name.replace(/\.\w+$/, ""), () => readFile(f)]));
  const typed = (value: string) => { if (value.trim()) { setText(""); take.current([["", () => readText(value.trim())]]); } };

  useEffect(() => {
    void readRoom().then(setRoom, e => setError(why(e)));
    const drop = params.get("drop");
    if (drop) void droppedFiles(drop).then(files);
    const paste = (e: ClipboardEvent) => {
      if ((e.target as HTMLElement).ariaLabel === "角色名") return;
      const data = e.clipboardData!;
      e.preventDefault();
      if (data.files.length) files(data.files); else typed(data.getData("text"));
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    const drag = (e: DragEvent) => { e.preventDefault(); setOver(e.type === "dragover"); if (e.type === "drop") files(e.dataTransfer?.files ?? []); };
    addEventListener("paste", paste); addEventListener("keydown", key);
    for (const type of ["dragover", "dragleave", "drop"] as const) addEventListener(type, drag);
    return () => { removeEventListener("paste", paste); removeEventListener("keydown", key); for (const type of ["dragover", "dragleave", "drop"] as const) removeEventListener(type, drag); };
  }, []);

  const run = async () => {
    setBusy(true); setError("");
    const left: Draft[] = [], done: string[] = [];
    for (const d of drafts) try { await save(d); done.push(d.name); } catch (e) { left.push({ ...d, error: why(e) }); }
    setBusy(false);
    if (done.length) void OBR.notification.show(`已导入 ${done.join("、")}`, "SUCCESS");
    if (!left.length) return close();
    setDrafts(left); show(left[0].key); setError(left.map(d => `${d.name}：${d.error}`).join("\n")); setRoom(await readRoom());
  };

  const open = drafts.find(d => d.key === shown) ?? drafts[0], unnamed = drafts.some(d => !d.name.trim());
  const choose = <button class="btn" disabled={busy} onClick={() => picker.current!.click()}>{drafts.length && !fixed ? "继续添加" : "选择文件"}</button>;
  return <div class={`panel col${over ? " over" : ""}`}>
    <header class="head" style={{ cursor: "default" }}><h1 class="serif">{fixed ? "更新角色卡" : "导入角色卡"}</h1><button class="icon" title="关闭" aria-label="关闭" onClick={close}><Icon name="close" /></button></header>
    {open && room ? <>
      <div class={`import${drafts.length < 2 ? " solo" : ""}`}>
        {drafts.length > 1 && <div class="queue scroll">{drafts.map(d => <div key={d.key} class={`${d === open ? "on" : ""}${d.error ? " failed" : ""}`}><button class="pick" aria-pressed={d === open} onClick={() => show(d.key)}><Bust src={imageOf(room.tokens.find(t => t.id === d.token))} /><span><b>{d.name || "未命名"}</b><small>{classLine(d.card)}</small></span></button><button class="icon" title="移除" aria-label={`移除${d.name}`} onClick={() => setDrafts(rows => rows.filter(r => r !== d))}><Icon name="close" /></button></div>)}</div>}
        <Sheet key={open.key} draft={open} room={room} taken={drafts.filter(d => d !== open).map(d => d.token)} onChange={patch => change(open.key, patch)} />
      </div>
      <footer class="import-foot"><div class="error" role="alert">{error}</div>{choose}<button class="btn main" disabled={busy || unnamed} onClick={() => void run()}>{fixed ? "更新" : drafts.length > 1 ? `导入 ${drafts.length} 张` : "导入"}</button></footer>
    </> : <div class="drop">
      <Glyph name="tied-scroll" /><h2 class="serif">{busy ? "正在读取" : "拖入角色卡"}</h2><div class="acts">{choose}{!fixed && <button class="btn main" disabled={busy} onClick={() => { void openEditor({ itemId: params.get("itemId") ?? "" }); close(); }}>新建角色卡</button>}</div>
      <form class="line" onSubmit={e => { e.preventDefault(); typed(text); }}><input class="grow" aria-label="JSON 或角色卡链接" placeholder="粘贴 JSON 或角色卡链接" value={text} onInput={e => setText(e.currentTarget.value)} /><button class="btn" disabled={busy || !text.trim()}>读取</button></form>
      {error && <div class="error" role="alert" style={{ whiteSpace: "pre-line" }}>{error}</div>}
      <nav class="links"><a href={assetUrl("DND5E人物卡_悲灵_弗人_枭熊适配版.xlsx")} download>2014 模板</a><a href={assetUrl("DND5R人物卡_悲灵_弗人_枭熊适配版.xlsx")} download>2024 模板</a></nav>
    </div>}
    <input ref={picker} type="file" accept=".xlsx,.json" multiple={!fixed} hidden onChange={e => { const rows = [...e.currentTarget.files ?? []]; e.currentTarget.value = ""; files(rows); }} />
  </div>;
}
const App = () => useReady() ? <Importer /> : null;
render(<App />, document.getElementById("root")!);
