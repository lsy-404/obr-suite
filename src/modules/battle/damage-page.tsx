import OBR from "@owlbear-rodeo/sdk";
import { render } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { bindPanelDrag } from "../../utils/panelDrag";
import { PANEL_IDS } from "../../utils/panelLayout";
import { check, rollDamage, saves, settleDamage, show, type Ctx } from "./combat";
import { readField } from "./geometry";
import { builtinPresets, damageText, hazardAction, hazardUnit, ownPresets, parseDamage, savePresets } from "./hazard";
import { Icon } from "./icons";
import { send, useReady } from "./page";
import { average, d20 } from "./roll";
import { readPlugins, rulesOf } from "./rules";
import { ABILITIES, ABILITY_NAMES, type Ability, type Hazard, type HurtRow } from "./types";
import { isUnit, loadUnits, readWorld } from "./unit";

type Check = "none" | "attack" | Ability;
interface Form { name: string; damage: string; check: Check; number: string; half: boolean; statuses: string }
const empty: Form = { name: "", damage: "", check: "none", number: "", half: true, statuses: "" };
const toForm = (h: Hazard): Form => ({ name: h.name, damage: damageText(h.damage), check: h.save?.ability ?? (h.toHit !== undefined ? "attack" : "none"), number: String(h.save?.dc ?? h.toHit ?? ""), half: h.save?.half ?? true, statuses: h.statuses?.join("、") ?? "" });

function toHazard(f: Form): Hazard | null {
  const damage = parseDamage(f.damage), number = Number(f.number), statuses = f.statuses.split(/[、,，\s]+/).filter(Boolean);
  if (!damage || !damage.length && !statuses.length || f.check !== "none" && (!f.number.trim() || !Number.isFinite(number))) return null;
  return {
    name: f.name.trim() || "伤害", damage, ...(f.check === "attack" ? { toHit: number } : f.check !== "none" && { save: { ability: f.check, dc: number, half: f.half } }), ...(statuses.length && { statuses }),
  };
}

type Part = { type: string; roll: { total: number } };
interface Verdict { parts: Part[]; factor: number; note: string }

function Damage() {
  const [ctx, setCtx] = useState<Ctx | null>(null), [ids, setIds] = useState<string[]>([]), [form, setForm] = useState<Form>(empty), [own, setOwn] = useState(ownPresets);
  const [verdicts, setVerdicts] = useState<Map<string, Verdict> | null>(null), head = useRef<HTMLElement>(null);
  const change = (patch: Partial<Form>) => { setForm(f => ({ ...f, ...patch })); if (!("name" in patch)) setVerdicts(null); };

  useEffect(() => bindPanelDrag(head.current!, PANEL_IDS.battleDamage), []);
  useEffect(() => {
    let run = 0;
    const read = async () => {
      const turn = ++run, [items, world, field] = await Promise.all([OBR.scene.items.getItems(isUnit), readWorld(), readField()]), rules = rulesOf(readPlugins(world.metadata)), units = await loadUnits(items, world, rules);
      if (turn === run) setCtx({ units, field, rules, inCombat: false, used: new Set(), moment: async () => [] });
    };
    void read();
    void OBR.player.getSelection().then(s => setIds(s ?? []));
    const offs = [OBR.scene.items.onChange(() => void read()), OBR.scene.onMetadataChange(() => void read()), OBR.player.onChange(p => setIds(p.selection ?? []))];
    return () => { run = -1; offs.forEach(off => off()); };
  }, []);
  const targets = ctx?.units.filter(u => ids.includes(u.id)) ?? [], key = targets.map(u => u.id).join();
  useEffect(() => setVerdicts(null), [key]);

  const hazard = useMemo(() => toHazard(form), [form]);
  const decide = async () => {
    if (!hazard || !ctx) return;
    const action = hazardAction(hazard), roller = { id: await OBR.player.getId(), hidden: false }, out = new Map<string, Verdict>();
    const throwDamage = async (on: typeof targets[number], crit = false): Promise<Part[]> => {
      const parts = rollDamage(hazard.damage, crit);
      if (parts.length) await show(hazardUnit(hazard.name, on), parts.flatMap(p => p.roll.dice), parts.reduce((n, p) => n + p.roll.modifier, 0), `${hazard.name} 伤害`, { ...roller, hidden: !on.item.visible });
      return parts;
    };
    if (action.kind === "attack") for (const t of targets) {
      const source = hazardUnit(hazard.name, t), c = check(ctx, source, t, action, true), d = d20(c.advantage), total = d.face + c.toHit, hit = d.face === 20 || d.face !== 1 && total >= c.ac;
      await show(source, d.dice, c.toHit, `${hazard.name} 命中`, { ...roller, hidden: !t.item.visible });
      out.set(t.id, { parts: await throwDamage(t, hit && (d.face === 20 || c.crit)), factor: hit ? 1 : 0, note: `${total} 对 AC ${c.ac}` });
    } else if (targets.length) {
      const rolls = await saves(ctx, hazardUnit(hazard.name, targets[0]), targets, action, targets[0].center, roller), parts = await throwDamage(targets[0]);
      for (const t of targets) { const r = rolls.get(t.id); out.set(t.id, { parts, factor: !r?.passed ? 1 : hazard.save!.half ? 0.5 : 0, note: r ? `豁免 ${r.total}` : "" }); }
    }
    setVerdicts(out);
  };
  const rows = hazard && ctx ? targets.map(unit => {
    const v = verdicts?.get(unit.id), parts = v?.parts ?? hazard.damage.map(d => ({ type: d.type, roll: { total: average(d.dice) } })), factor = v?.factor ?? 1;
    const done = settleDamage(ctx, parts, unit, {}, factor), left = unit.hp === null ? null : Math.max(0, unit.hp - Math.max(0, done.amount - unit.tempHp));
    return { unit, v, factor, done, left };
  }) : [];
  const settled = !!verdicts || !!hazard && !hazard.save && hazard.toHit === undefined && hazard.damage.every(d => !/d/i.test(d.dice));
  const land = () => {
    send({ kind: "hurt", name: hazard!.name, rows: rows.map(({ unit, factor, v }): HurtRow => {
      const parts = v?.parts ?? hazard!.damage.map(d => ({ type: d.type, roll: { total: average(d.dice) } }));
      return { id: unit.id, damage: parts.map(p => ({ type: p.type, amount: settleDamage(ctx!, [p], unit, {}, factor).amount })), ...(factor === 1 && hazard!.statuses && { statuses: hazard!.statuses }) };
    }) });
    setVerdicts(null);
  };
  const store = (next: Hazard[]) => { savePresets(next); setOwn(next); };
  const factorOf = (id: string, factor: number) => setVerdicts(m => new Map(m).set(id, { ...m!.get(id)!, factor }));

  return <div class="panel col">
    <header class="head" ref={head}><h1 class="serif">造成伤害</h1><button class="icon" title="关闭" aria-label="关闭" onPointerDown={e => e.stopPropagation()} onClick={() => send({ kind: "panel", panel: "damage" })}><Icon name="close" /></button></header>
    <div class="presets scroll">
      {own.map(h => <span class="preset" key={h.name}><button class="btn" onClick={() => { setForm(toForm(h)); setVerdicts(null); }}>{h.name}</button><button class="icon" title={`删除${h.name}`} aria-label={`删除${h.name}`} onClick={() => store(own.filter(o => o !== h))}><Icon name="close" /></button></span>)}
      {builtinPresets.filter(b => !own.some(o => o.name === b.name)).map(h => <button class="btn" key={h.name} onClick={() => { setForm(toForm(h)); setVerdicts(null); }}>{h.name}</button>)}
    </div>
    <div class="fields">
      <input class="wide" value={form.damage} placeholder="2d10 火焰 + 1d6 穿刺" aria-label="伤害" onInput={e => change({ damage: e.currentTarget.value })} />
      <select aria-label="检定" value={form.check} onChange={e => change({ check: e.currentTarget.value as Check })}><option value="none">直接命中</option><option value="attack">攻击检定</option>{ABILITIES.map(a => <option key={a} value={a}>{ABILITY_NAMES[a]}豁免</option>)}</select>
      {form.check !== "none" && <input inputMode="numeric" value={form.number} placeholder={form.check === "attack" ? "命中 +5" : "DC 15"} aria-label={form.check === "attack" ? "命中加值" : "豁免 DC"} onInput={e => change({ number: e.currentTarget.value })} />}
      {form.check !== "none" && form.check !== "attack" && <label class="tick"><input type="checkbox" checked={form.half} onChange={e => change({ half: e.currentTarget.checked })} />成功减半</label>}
      <input value={form.statuses} placeholder="附加状态" aria-label="附加状态" onInput={e => change({ statuses: e.currentTarget.value })} />
      <input value={form.name} placeholder="名称" aria-label="名称" onInput={e => change({ name: e.currentTarget.value })} />
      <button class="btn" disabled={!hazard || !form.name.trim()} onClick={() => store([hazard!, ...own.filter(o => o.name !== hazard!.name)])}>存为预设</button>
    </div>
    <div class="verdicts scroll">
      {!targets.length ? <div class="empty">选中画布上的目标</div> : rows.map(({ unit, v, factor, done, left }) => <div class="verdict" key={unit.id}>
        <img src={unit.image} alt="" />
        <div><b>{unit.name}</b><p>{[v?.note, done.text && `${settled ? "" : "约 "}${done.text}`, factor === 1 ? hazard?.statuses?.join("、") : !done.text && "没有受伤"].filter(Boolean).join(" · ")}</p>
          {v && <span class="factors">{([[1, "全额"], [0.5, "减半"], [0, "无"]] as const).map(([f, name]) => <button key={f} class={factor === f ? "on" : ""} aria-pressed={factor === f} onClick={() => factorOf(unit.id, f)}>{name}</button>)}</span>}</div>
        {unit.hp !== null && <span class={`hpto${left === 0 ? " down" : ""}`}>{unit.hp} → {left === 0 ? "倒下" : left}</span>}
      </div>)}
    </div>
    <div class="foot">
      <button class={`btn${settled ? "" : " main"}`} disabled={!hazard || !targets.length} onClick={() => void decide()}>{verdicts ? "重掷" : "掷骰"}</button>
      <button class={`btn${settled ? " main" : ""}`} disabled={!settled || !rows.length} onClick={land}>应用</button>
    </div>
  </div>;
}
const App = () => useReady() ? <Damage /> : null;
render(<App />, document.getElementById("root")!);
