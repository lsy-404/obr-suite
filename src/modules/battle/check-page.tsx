import OBR from "@owlbear-rodeo/sdk";
import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { bindPanelDrag } from "../../utils/panelDrag";
import { PANEL_IDS } from "../../utils/panelLayout";
import { abilityCheck, bonusOf, saveCheck, SKILL_GLYPH, SKILLS, type Check } from "./checks";
import { Glyph } from "./icons";
import { useBarState, useReady, useUnits, send } from "./page";
import { Choices, Head, Stepper } from "./parts";
import { DICE } from "./roll";
import { ABILITIES, ABILITY_NAMES } from "./types";
import "./bar.css";

const ART = { str: "biceps", dex: "wingfoot", con: "heart-armor", int: "brain", wis: "all-seeing-eye", cha: "conversation" };
function Checks() {
  const state = useBarState(), units = useUnits(), head = useRef<HTMLElement>(null), [gm, setGm] = useState(false), [picked, setPicked] = useState<string[]>([]);
  const [lean, setLean] = useState<"adv" | "none" | "dis">("none"), [bonus, setBonus] = useState(""), [hasDc, setHasDc] = useState(false), [dc, setDc] = useState(15), [secret, setSecret] = useState(false), [call, setCall] = useState(false);
  useEffect(() => bindPanelDrag(head.current!, PANEL_IDS.battleCheck), []);
  useEffect(() => {
    void OBR.player.getRole().then(r => setGm(r === "GM"));
    void OBR.player.getSelection().then(s => setPicked(s ?? []));
    return OBR.player.onChange(p => setPicked(p.selection ?? []));
  }, []);
  const chosen = units.filter(u => gm ? picked.includes(u.id) : u.id === state?.unitId), list = chosen.length ? chosen : units.filter(u => u.id === state?.unitId), one = list.length === 1 ? list[0] : null;
  const extra = bonus.replace(/\s/g, ""), bad = !!extra && !DICE.test(extra);
  const go = (c: Check) => send({ kind: gm && call ? "call" : "check", ids: list.map(u => u.id), check: c.id, advantage: lean, bonus: extra, dc: hasDc ? dc : null, secret });
  const button = (c: Check, icon?: string) => { const n = one ? bonusOf(one, c) : null; return <button key={c.id} class="test" disabled={!list.length || bad} onClick={() => go(c)}>{icon && <Glyph name={icon} />}<span>{c.kind === "save" ? "豁免" : c.name}</span>{n !== null && <b>{n < 0 ? "−" : "+"}{Math.abs(n)}</b>}</button>; };
  return <div class="panel col">
    <Head title="检定" panel="check" handle={head} />
    <div class="faces">{list.length ? list.map(u => <span key={u.id} title={u.name}><img src={u.image} alt="" />{one && <b class="serif">{u.name}</b>}</span>) : <span>选中画布上的角色</span>}</div>
    <div class="line pad"><Choices label="优势" value={lean} options={[["adv", "优势"], ["none", "普通"], ["dis", "劣势"]]} onChange={setLean} /><input class={`grow${bad ? " bad" : ""}`} placeholder="加值，如 1d4+2" aria-label="额外加值" value={bonus} onInput={e => setBonus(e.currentTarget.value)} /></div>
    <div class="line pad"><label class="tick"><input type="checkbox" checked={hasDc} onChange={e => setHasDc(e.currentTarget.checked)} />DC</label>{hasDc && <Stepper label="DC" value={dc} min={1} max={40} onChange={setDc} />}<label class="tick"><input type="checkbox" checked={secret} onChange={e => setSecret(e.currentTarget.checked)} />暗骰</label>{gm && <label class="tick"><input type="checkbox" checked={call} onChange={e => setCall(e.currentTarget.checked)} />由玩家掷骰</label>}</div>
    <div class="tests scroll">{ABILITIES.map(a => <section key={a}><h2 class="serif"><Glyph name={ART[a]} />{ABILITY_NAMES[a]}</h2><div>{button(abilityCheck(a))}{button(saveCheck(a))}{SKILLS.filter(s => s.ability === a).map(s => button(s, SKILL_GLYPH[s.id]))}</div></section>)}</div>
  </div>;
}
const App = () => useReady() ? <Checks /> : null;
render(<App />, document.getElementById("root")!);
