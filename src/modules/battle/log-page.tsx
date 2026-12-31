import OBR from "@owlbear-rodeo/sdk";
import { render } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { bindPanelDrag } from "../../utils/panelDrag";
import { PANEL_IDS } from "../../utils/panelLayout";
import { Rich } from "../glossary/term";
import { Icon } from "./icons";
import { compose, readCloud, readLocal } from "./log";
import { send, useReady } from "./page";
import { Choices, Head } from "./parts";
import { BC_LOG_CHANGED, type LogEntry } from "./types";

type Part = "all" | "fight" | "roll" | "move" | "item";
const PARTS: (readonly [Part, string])[] = [["all", "全部"], ["fight", "战斗"], ["roll", "检定"], ["move", "移动"], ["item", "物品"]];
const KINDS: Record<Exclude<Part, "all">, LogEntry["kind"][]> = { fight: ["attack", "save", "heal", "hp", "status", "turn"], roll: ["roll"], move: ["move"], item: ["item"] };

function Log() {
  const [part, setPart] = useState<Part>("all");
  const [cloud, setCloud] = useState<LogEntry[]>([]), [local, setLocal] = useState(readLocal), [gm, setGm] = useState(false), [text, setText] = useState(""), [secret, setSecret] = useState(false);
  const head = useRef<HTMLElement>(null), list = useRef<HTMLDivElement>(null);
  useEffect(() => bindPanelDrag(head.current!, PANEL_IDS.battleLog), []);
  useEffect(() => {
    void OBR.player.getRole().then(r => setGm(r === "GM"));
    void readCloud().then(setCloud).catch(error => console.warn("[battle] log read failed", error));
    return OBR.broadcast.onMessage(BC_LOG_CHANGED, () => setLocal(readLocal()));
  }, []);
  const rows = useMemo(() => compose([...cloud, ...local]).filter(r => (gm || !r.entry.gm) && (part === "all" || KINDS[part].includes(r.entry.kind))), [cloud, local, gm, part]);
  useEffect(() => { list.current!.scrollTop = list.current!.scrollHeight; }, [rows.length]);
  const download = () => {
    const body = rows.filter(r => !r.undone).map(({ entry: e }) => e.kind === "turn" ? `\n## ${e.text}\n` : `- ${new Date(e.ts).toLocaleTimeString("zh-CN", { hour12: false })} ${e.text}${e.detail ? `（${e.detail}）` : ""}`).join("\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([`# 跑团记录\n${body}\n`], { type: "text/markdown" }));
    link.download = `battle-log-${new Date().toISOString().slice(0, 10)}.md`;
    link.click();
    URL.revokeObjectURL(link.href);
  };
  const say = () => { if (text.trim()) send({ kind: "say", text: text.trim().slice(0, 500), gm: secret }); setText(""); };
  return <div class="panel col">
    <Head title="记录" panel="log" handle={head}>
      <button class="icon" title="规则与图标" aria-label="规则与图标" onClick={() => send({ kind: "panel", panel: "rules" })}><Icon name="gear" /></button>
      <button class="icon" title="导出 Markdown" aria-label="导出 Markdown" onClick={download}><Icon name="scroll" /></button>
    </Head>
    <Choices label="记录类型" value={part} options={PARTS} onChange={setPart} />
    <div class="log scroll" ref={list}>
      {rows.length ? rows.map(({ entry: e, undone, state }, i) => <div key={e.id} class={`row ${e.kind}${undone ? " undone" : ""}${e.gm ? " gm" : ""}`}>
        <Rich text={e.text} />{e.detail && <small><Rich text={e.detail} /></small>}
        {gm && state && !undone && <button class="icon" title="回到这一步之前" aria-label="回到这一步之前" onClick={() => send({ kind: "undo", ids: rows.slice(i).filter(r => !r.undone && r.state).map(r => r.entry.id) })}><Icon name="back" /></button>}
      </div>) : <div class="empty">还没有记录</div>}
    </div>
    <form class="say" onSubmit={e => { e.preventDefault(); say(); }}>
      <input value={text} onInput={e => setText(e.currentTarget.value)} placeholder="写一条记录" aria-label="写一条记录" maxLength={500} />
      {gm && <button type="button" class={`icon${secret ? " on" : ""}`} title="仅主持人可见" aria-label="仅主持人可见" aria-pressed={secret} onClick={() => setSecret(!secret)}><Icon name="hide" /></button>}
    </form>
  </div>;
}
const App = () => useReady() ? <Log /> : null;
render(<App />, document.getElementById("root")!);
