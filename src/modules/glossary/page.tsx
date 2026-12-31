import OBR from "@owlbear-rodeo/sdk";
import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import "../battle/battle.css";
import "./glossary.css";
import { Icon } from "../battle/icons";
import { BC_GLOSSARY_SHOW, GLOSSARY_ID } from "./index";
import { lookup, type Passage } from "./lookup";
import { splitTerms } from "./terms";

/** Wraps known terms in already-sanitised rulebook text. */
function linkTerms(root: HTMLElement, self: string): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), nodes: Text[] = [];
  while (walker.nextNode()) if (!walker.currentNode.parentElement?.closest("h1,h2,h3,h4,h5,h6")) nodes.push(walker.currentNode as Text);
  for (const node of nodes) {
    const parts = splitTerms(node.data);
    if (parts.every(part => typeof part === "string" || part.term === self)) continue;
    node.replaceWith(...parts.map(part => {
      if (typeof part === "string" || part.term === self) return typeof part === "string" ? part : part.text;
      const link = document.createElement("span");
      link.className = "gloss";
      link.tabIndex = 0;
      link.setAttribute("role", "button");
      link.dataset.term = part.term;
      link.textContent = part.text;
      return link;
    }));
  }
}

const close = () => void OBR.popover.close(GLOSSARY_ID);

function Card() {
  const [stack, setStack] = useState(() => [new URLSearchParams(location.search).get("term") ?? ""]);
  const [result, setResult] = useState<{ term: string; passage?: Passage; error?: string }>();
  const body = useRef<HTMLDivElement>(null);
  const term = stack[stack.length - 1];
  const push = (next: string) => setStack(s => s[s.length - 1] === next ? s : [...s, next]);
  const current = result?.term === term ? result : undefined;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    addEventListener("keydown", onKey);
    let unsubscribe: (() => void) | undefined;
    OBR.onReady(() => { unsubscribe = OBR.broadcast.onMessage(BC_GLOSSARY_SHOW, event => push((event.data as { term: string }).term)); });
    return () => { removeEventListener("keydown", onKey); unsubscribe?.(); };
  }, []);
  useEffect(() => {
    let live = true;
    lookup(term).then(
      passage => { if (live) setResult({ term, passage }); },
      (error: Error) => { if (live) setResult({ term, error: error.message }); },
    );
    return () => { live = false; };
  }, [term]);
  useEffect(() => {
    const host = body.current!;
    const element = current?.passage?.element.cloneNode(true) as HTMLElement | undefined;
    if (element) linkTerms(element, term);
    host.replaceChildren(element ?? current?.error ?? "加载中…");
    host.scrollTop = 0;
  }, [current, term]);

  const follow = (event: Event) => {
    const next = (event.target as Element).closest<HTMLElement>("[data-term]")?.dataset.term;
    if (next) push(next);
  };
  return (
    <div class="panel col">
      <header class="head">
        {stack.length > 1 && <button class="icon" aria-label="返回" onClick={() => setStack(s => s.slice(0, -1))}><Icon name="back" /></button>}
        <h1 class="serif">{current?.passage?.title ?? term}</h1>
        <button class="icon" aria-label="关闭" onClick={close}><Icon name="close" /></button>
      </header>
      <div ref={body} class="scroll gloss-body" onClick={follow} onKeyDown={event => { if (event.key === "Enter") follow(event); }} />
    </div>
  );
}

render(<Card />, document.getElementById("root")!);
