import type { ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { openTerm } from "./index";
import { splitTerms } from "./terms";
import "./glossary.css";

export function Term({ name, children }: { name: string; children?: ComponentChildren }) {
  const timer = useRef(0);
  const cancel = () => clearTimeout(timer.current);
  useEffect(() => cancel, []);
  const open = (event: Event) => { event.stopPropagation(); cancel(); openTerm(name); };
  return (
    <span class="gloss" role="button" tabIndex={0}
      onPointerEnter={event => { cancel(); if (event.pointerType === "mouse") timer.current = window.setTimeout(() => openTerm(name), 400); }}
      onPointerLeave={cancel}
      onClick={open}
      onKeyDown={event => { if (event.key === "Enter" && event.target === event.currentTarget) { event.preventDefault(); open(event); } }}>
      {children ?? name}
    </span>
  );
}

export function Rich({ text }: { text: string }) {
  return <>{splitTerms(text).map((part, i) => typeof part === "string" ? part : <Term key={`${i}:${part.term}`} name={part.term}>{part.text}</Term>)}</>;
}
