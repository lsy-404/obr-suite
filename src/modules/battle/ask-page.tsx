import { render } from "preact";
import { useEffect } from "preact/hooks";
import { Rich } from "../glossary/term";
import { send, useBarState, useReady } from "./page";
import { ASK_MS } from "./types";

function Asking() {
  const ask = useBarState()?.asks[0];
  const answer = (option: string | null) => ask && send({ kind: "answer", id: ask.id, option });
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") answer(null); };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [ask?.id]);
  if (!ask) return null;
  return <div class="panel col ask" role="alertdialog" aria-label={ask.text}>
    <div class="scene">{ask.image && <img src={ask.image} alt="" />}<div><b class="serif">{ask.unit}</b><p><Rich text={ask.text} /></p></div></div>
    <div class="choices">
      {ask.options.map(o => <button key={o.id} class="btn choice" onClick={() => answer(o.id)}><b>{o.name}</b><span>{o.note}</span></button>)}
      <button class="btn choice" onClick={() => answer(null)}>{ask.decline}</button>
    </div>
    <div class="clock" key={ask.id} style={{ animationDuration: `${ASK_MS}ms`, animationDelay: `${ask.until - ASK_MS - Date.now()}ms` }} />
  </div>;
}
const App = () => useReady() ? <Asking /> : null;
render(<App />, document.getElementById("root")!);
