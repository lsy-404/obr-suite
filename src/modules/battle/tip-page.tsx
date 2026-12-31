import OBR from "@owlbear-rodeo/sdk";
import { render } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { textColorFor } from "../statusTracker/types";
import { Art } from "./art";
import { actionGlyph, ELEMENT } from "./glyph-map";
import { Glyph } from "./icons";
import { useReady } from "./page";
import { ABILITIES, ABILITY_NAMES, BC_STATE_QUERY, BC_TIP, type Action, type Damage, type Sheet, type Tip } from "./types";
import { modifier } from "./unit";
import "./bar.css";

const COST = { action: "动作", bonus: "附赠动作", reaction: "反应", free: "" };
const KIND = { weapon: "武器攻击", common: "通用动作", feature: "特性", item: "物品", spell: "法术" };
const signed = (n: number) => `${n < 0 ? "−" : "+"}${Math.abs(n)}`;

function span(dice: string[]): string {
  let low = 0, high = 0;
  for (const part of dice.join("+").replace(/-/g, "+-").split("+").filter(Boolean)) {
    const m = /^(-?)(\d*)d(\d+)$/i.exec(part), n = m ? Number(m[2] || 1) : Number(part);
    if (m) { low += m[1] ? -n * Number(m[3]) : n; high += m[1] ? -n : n * Number(m[3]); } else { low += n; high += n; }
  }
  return low === high ? `${low}` : `${Math.max(0, low)}~${high}`;
}

function ActionCard({ action: a, level, why }: { action: Action; level?: number; why?: string }) {
  const [icon, color] = actionGlyph(a), extra = a.upcast && a.level ? (level ?? a.level) - a.level : 0, more = extra > 0 ? /(\d+)d(\d+)/.exec(a.upcast!) : null;
  const damage: Damage[] = [...a.damage ?? [], ...(more && a.damage?.length ? [{ dice: `${Number(more[1]) * extra}d${more[2]}`, type: a.damage[0].type }] : [])];
  const heal = a.heal && [a.heal, ...(more ? [`${Number(more[1]) * extra}d${more[2]}`] : [])];
  const reach = a.range ? `${a.range}${a.longRange ? `/${a.longRange}` : ""} 尺` : a.reach ? `触及 ${a.reach} 尺` : a.group === "spell" ? "自身" : "";
  const facts: [string, string][] = [
    ...(a.kind === "attack" ? [["wide-arrow-dunk", `攻击检定 ${signed(a.toHit ?? 0)}`] as [string, string]] : []),
    ...(a.save ? [["rolling-dices", `${ABILITY_NAMES[a.save.ability]}豁免 DC ${a.save.dc}${a.save.half ? "，成功减半" : ""}`] as [string, string]] : []),
    ...(reach ? [["crosshair", reach] as [string, string]] : []),
    ...(a.area ? [["star-formation", `${a.area.size} 尺${{ sphere: "球形", cone: "锥形", line: "直线" }[a.area.shape]}`] as [string, string]] : []),
    ...(a.concentration ? [["concentration-orb", "专注"] as [string, string]] : []),
  ];
  return <>
    <header><div class="tile" style={{ "--c": color } as any}><Art name={a.name} english={a.english} icon={icon} color={color} /></div>
      <div><h1 class="serif">{a.name}</h1><p>{a.group === "spell" ? [a.level ? `${a.level} 环` : "戏法", a.school].filter(Boolean).join(" ") : KIND[a.group]}</p></div></header>
    {(damage.length > 0 || heal) && <div class="harm"><b class={heal ? "good" : ""}>{span(heal || damage.map(d => d.dice))} {heal ? "治疗" : "伤害"}</b>
      {heal ? <span style={{ color: "#8fe08a" }}><Glyph name="healing" />{heal.join("+")}</span> : damage.map((d, i) => { const e = ELEMENT[d.type]; return <span key={i} style={{ color: e?.[1] }}>{e && <Glyph name={e[0]} />}{d.dice} {d.type}</span>; })}</div>}
    {a.desc && <p class="words">{a.desc.replace(/\n+/g, "\n")}</p>}
    {facts.length > 0 && <div class="facts">{facts.map(([g, text]) => <span key={text}><Glyph name={g} />{text}</span>)}</div>}
    <footer>{a.cost !== "free" && <span><i class={`gem ${a.cost}`} />{COST[a.cost]}</span>}{a.level ? <span><i class="gem slotgem" />{level ?? a.level} 环法术位</span> : null}{why && <em>{why}</em>}</footer>
  </>;
}

const SheetCard = ({ sheet: s }: { sheet: Sheet }) => <>
  <header><img src={s.image} alt="" /><div><h1 class="serif">{s.name}</h1><p>{s.note}</p></div><strong>{s.hp ?? "—"}<small>/{s.maxHp}{s.tempHp ? ` +${s.tempHp}` : ""}</small></strong></header>
  <div class="six">{ABILITIES.map(k => <div key={k}><span>{ABILITY_NAMES[k]}</span><b>{signed(modifier(s.abilities[k]))}</b><small>{s.abilities[k]}</small><u>豁免 {signed(s.saves[k])}</u></div>)}</div>
  <dl>{s.facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
  {s.statuses.length > 0 && <div class="marks">{s.statuses.map(x => <span key={x.id} class="pill" style={{ background: x.color, color: textColorFor(x.color) }}>{x.name}{x.rounds ? ` ${x.rounds} 轮` : ""}</span>)}</div>}
</>;

function Card() {
  const [tip, setTip] = useState<Tip | null>(null), ref = useRef<HTMLDivElement>(null), [left, setLeft] = useState(0);
  useEffect(() => {
    const off = OBR.broadcast.onMessage(BC_TIP, e => { if (e.data) setTip(e.data as Tip); });
    void OBR.broadcast.sendMessage(BC_STATE_QUERY, {}, { destination: "LOCAL" });
    return off;
  }, []);
  useLayoutEffect(() => { if (tip && ref.current) setLeft(Math.max(0, Math.min(tip.x - ref.current.offsetWidth / 2, innerWidth - ref.current.offsetWidth))); }, [tip]);
  return tip && <div class={`tip${location.search ? " below" : ""}`} ref={ref} style={{ left }}>{"sheet" in tip ? <SheetCard sheet={tip.sheet} /> : <ActionCard {...tip} />}</div>;
}
const App = () => useReady() ? <Card /> : null;
render(<App />, document.getElementById("root")!);
