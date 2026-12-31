import OBR from "@owlbear-rodeo/sdk";
import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { bindPanelDrag } from "../../utils/panelDrag";
import { PANEL_IDS } from "../../utils/panelLayout";
import { parseStatInput, patchBubbles } from "../../utils/statEdit";
import { textColorFor } from "../statusTracker/types";
import { openTerm } from "../glossary";
import { Term } from "../glossary/term";
import { speedOf, spent } from "./combat";
import { actionIcon, Icon } from "./icons";
import { send, useBarState, useReady, useUnit } from "./page";
import { slots } from "./unit";
import { ABILITY_NAMES, type Action, type Group } from "./types";

type Tab = "common" | "spell" | "feature";
const TABS: [Tab, string, Group[]][] = [["common", "常用", ["weapon", "common"]], ["spell", "法术", ["spell"]], ["feature", "特性", ["feature"]]];
const COSTS = { action: "动作", bonus: "附赠动作", reaction: "反应", free: "" };

function summary(a: Action): string {
  const reach = a.range ? `${a.range}${a.longRange ? `/${a.longRange}` : ""} 尺` : a.reach ? `触及 ${a.reach} 尺` : "";
  const area = a.area && `${a.area.size} 尺${{ sphere: "球形", cone: "锥形", line: "直线" }[a.area.shape]}`;
  return [COSTS[a.cost], a.kind === "attack" && `命中 ${a.toHit! < 0 ? "" : "+"}${a.toHit}`, a.save && `${ABILITY_NAMES[a.save.ability]}豁免 DC ${a.save.dc}`, a.damage?.map(d => `${d.dice} ${d.type}`.trim()).join(" + "), a.heal && `恢复 ${a.heal}`, area, reach, a.concentration && "专注", a.kind !== "attack" && a.desc?.replace(/\s+/g, " ")].filter(Boolean).join(" · ");
}

function Hp({ id, hp, max, temp }: { id: string; hp: number | null; max: number; temp: number }) {
  const [edit, setEdit] = useState(false);
  const save = (value: string) => {
    setEdit(false);
    const next = value.trim() && parseStatInput(value, hp ?? 0);
    if (typeof next === "number") void patchBubbles(id, { health: Math.max(0, next), "max health": max || next });
  };
  if (edit) return <span class="hp"><input autofocus aria-label="生命值" placeholder="-5 或 12" ref={el => el?.focus()} onBlur={e => save(e.currentTarget.value)} onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setEdit(false); }} /></span>;
  return <button class="hp" title="修改生命值" onClick={() => setEdit(true)}>{hp ?? "—"}/{max || "—"}{temp ? <span style={{ color: "#8fc4ef" }}> +{temp}</span> : null}</button>;
}

function Bar() {
  const state = useBarState(), shown = useUnit(state?.unitId ?? null), [tab, setTab] = useState<Tab>("common"), [level, setLevel] = useState<number | null>(null), [hover, setHover] = useState<Action | null>(null), [gm, setGm] = useState(false);
  const grip = useRef<HTMLDivElement>(null), row = useRef<HTMLDivElement>(null), id = shown?.unit.id;
  useEffect(() => grip.current ? bindPanelDrag(grip.current, PANEL_IDS.battleBar) : undefined, [!shown]);
  useEffect(() => { setLevel(null); setHover(null); }, [id]);
  useEffect(() => { row.current?.scrollTo(0, 0); }, [id, tab, level]);
  useEffect(() => { void OBR.player.getRole().then(r => setGm(r === "GM")); }, []);
  if (!state || !shown) return null;
  const { unit, rules } = shown, pool = slots(unit), speed = speedOf(unit, rules), left = Math.max(0, speed - unit.turn.moved);
  const tabs = TABS.filter(([key, , groups]) => key === "common" || unit.actions.some(a => groups.includes(a.group))), groups = (tabs.find(t => t[0] === tab) ?? tabs[0])[2];
  const list = unit.actions.filter(a => groups.includes(a.group) && (tab !== "spell" || level === null || (level === 0 ? !a.level : !!a.level && a.level <= level)));
  const mine = !state.inCombat || !state.activeId || state.activeId === unit.id;
  const focus = hover ?? unit.actions.find(a => a.id === state.aim), ratio = unit.maxHp ? Math.max(0, Math.min(1, (unit.hp ?? 0) / unit.maxHp)) : 0, around = 2 * Math.PI * 35;
  const toggle = (key: "action" | "bonus" | "reaction") => send({ kind: "turn", unitId: unit.id, patch: { [key]: !unit.turn[key], ...(key === "action" && { attacks: 0 }) } });

  return <div class="panel bar">
    <div class="grip" ref={grip} />
    <div class="who">
      <div class="face">
        <img src={unit.image} alt="" />
        <svg viewBox="0 0 76 76"><circle cx="38" cy="38" r="35" fill="none" stroke="#3a2c22" stroke-width="5" /><circle cx="38" cy="38" r="35" fill="none" stroke={ratio > 0.5 ? "#86c27c" : ratio > 0.25 ? "#e0a040" : "#d8543f"} stroke-width="5" stroke-dasharray={`${around * ratio} ${around}`} /></svg>
        <span class="ac" title="护甲等级">{unit.ac}</span>
      </div>
      <div class="name serif" title={unit.name}>{unit.name}</div>
      <Hp id={unit.id} hp={unit.hp} max={unit.maxHp} temp={unit.tempHp} />
      <div class="pills">{unit.statuses.map(s => <Term key={s.id} name={s.name}><span class="pill" style={{ background: s.color, color: textColorFor(s.color) }}>{s.name}{s.rounds ? ` ${s.rounds}` : ""}</span></Term>)}</div>
    </div>
    <div class="mid">
      <div class="info">{state.waiting ? <b>等待反应…</b> : focus && <><b>{focus.name}</b><span>{summary(focus)}</span></>}</div>
      <div class="slots" ref={row} onWheel={e => { e.currentTarget.scrollLeft += e.deltaY || e.deltaX; }}>
        {list.map(a => {
          const [icon, color] = actionIcon(a), rank = a.level ? Math.max(a.level, level ?? 0) : 0, empty = !!rank && !!pool.length && !pool.some(s => s.level === rank && s.current > 0);
          return <button key={a.id} class={`slot${state.aim === a.id ? " on" : ""}`} disabled={empty || !!spent(unit, a, state.inCombat)} onMouseEnter={() => setHover(a)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(a)} onBlur={() => setHover(null)}
            onContextMenu={e => { e.preventDefault(); void openTerm(a.name); }}
            onClick={() => send({ kind: "aim", unitId: unit.id, action: a, ...(rank && { level: rank }) })}>
            <Icon name={icon} color={color} /><span>{a.name}</span>{a.cost !== "free" && <i class={a.cost} />}{a.level ? <em>{a.level}</em> : null}
          </button>;
        })}
      </div>
      <div class="tabs">
        {tabs.map(([key, name]) => <button key={key} class={tab === key ? "on" : ""} onClick={() => { setTab(key); setLevel(null); }}>{name}</button>)}
        {tab === "spell" && <><hr /><button class={level === 0 ? "on" : ""} onClick={() => setLevel(level === 0 ? null : 0)}>戏法</button>
          {pool.map(s => <button key={s.level} class={level === s.level ? "on" : ""} aria-label={`${s.level} 环，剩余 ${s.current}/${s.max}`} onClick={() => setLevel(level === s.level ? null : s.level)}>{s.level}环<span class="pips">{Array.from({ length: s.max }, (_, i) => <i key={i} class={i < s.current ? "" : "off"} />)}</span></button>)}</>}
      </div>
    </div>
    <div class="turn">
      <div class="points">{(["action", "bonus", "reaction"] as const).map(k => <button key={k} class={`point ${k}${unit.turn[k] && !(k === "action" && unit.turn.attacks) ? " used" : ""}`} title={COSTS[k]} aria-label={COSTS[k]} aria-pressed={!unit.turn[k]} onClick={() => toggle(k)} />)}</div>
      <div class="steps" title="移动力"><div style={{ width: `${speed ? left / speed * 100 : 0}%` }} /><span>{Math.round(left)}/{speed} 尺</span></div>
      {state.inCombat && <button class="btn main end serif" disabled={!mine} onClick={() => send({ kind: "end-turn" })}>结束回合</button>}
    </div>
    <div class="tools">
      <button class={`icon${state.tool ? " on" : ""}`} title="移动与攻击 (Y)" aria-label="移动与攻击" onClick={() => send({ kind: "tool" })}><Icon name="target" /></button>
      {gm && <button class="icon" title="造成伤害" aria-label="造成伤害" onClick={() => send({ kind: "panel", panel: "damage" })}><Icon name="fire" /></button>}
      <button class="icon" title="背包" aria-label="背包" onClick={() => send({ kind: "panel", panel: "bag" })}><Icon name="bag" /></button>
      <button class="icon" title="战斗记录" aria-label="战斗记录" onClick={() => send({ kind: "panel", panel: "log" })}><Icon name="scroll" /></button>
    </div>
  </div>;
}

addEventListener("keydown", e => { if (e.key === "Escape") send({ kind: "cancel" }); });
const App = () => useReady() ? <Bar /> : null;
render(<App />, document.getElementById("root")!);
