import { CLOUD_ORIGIN } from "../../cloud";

const SEARCH = "https://5echmsearch.kagangtuya.top/api/search";
export interface RulebookHit { title: string; path: string; snippet: string }

const BOOKS = ["玩家手册2024", "玩家手册", "城主指南2024", "怪物图鉴2025"];
const rank = (hit: RulebookHit, keyword: string) => {
  const book = BOOKS.indexOf(hit.path.split("/")[1]);
  return (hit.title.trim() === keyword ? 0 : BOOKS.length + 1) + (book < 0 ? BOOKS.length : book);
};

export async function searchRulebook(keyword: string, signal: AbortSignal): Promise<RulebookHit[]> {
  const response = await fetch(`${SEARCH}?${new URLSearchParams({ keyword, page: "1", pageSize: "20" })}`, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { results = [] } = await response.json() as { results?: { title: string; path: string; preview?: string }[] };
  const hits = results.map(r => ({ title: r.title, path: `topics/${r.path.replace(/\\/g, "/").replace(/^\/+/, "").replace(/^topics\//i, "")}`, snippet: (r.preview ?? "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").slice(0, 80) }));
  return [...new Map(hits.map(hit => [`${hit.path}\n${hit.title}`, hit])).values()].sort((a, b) => rank(a, keyword) - rank(b, keyword));
}

const KEEP = new Set(["H1", "H2", "H3", "H4", "H5", "H6", "P", "BR", "B", "STRONG", "I", "EM", "U", "SUP", "SUB", "TABLE", "THEAD", "TBODY", "TR", "TD", "TH", "UL", "OL", "LI", "HR", "DIV", "BLOCKQUOTE"]);
const DROP = new Set(["SCRIPT", "STYLE", "HEAD", "IFRAME", "OBJECT", "TEMPLATE", "NOSCRIPT", "SVG", "FORM"]);

function clean(from: Node, to: Node): void {
  for (const node of from.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) to.appendChild(document.createTextNode(node.textContent ?? ""));
    if (!(node instanceof Element) || DROP.has(node.tagName.toUpperCase())) continue;
    if (!KEEP.has(node.tagName)) { clean(node, to); continue; }
    const copy = document.createElement(node.tagName);
    for (const span of ["colspan", "rowspan"]) if (/^\d{1,2}$/.test(node.getAttribute(span) ?? "")) copy.setAttribute(span, node.getAttribute(span)!);
    clean(node, copy);
    to.appendChild(copy);
  }
}

/** Fetches one page and rebuilds it from plain structural elements only. */
export async function loadRulebookPage(path: string): Promise<HTMLElement> {
  const response = await fetch(new URL(`/api/chm?${new URLSearchParams({ path })}`, CLOUD_ORIGIN));
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? `HTTP ${response.status}`);
  const page = document.createElement("div");
  page.className = "rulebook";
  clean(new DOMParser().parseFromString(await response.text(), "text/html").body, page);
  return page;
}

export function findPassage(page: HTMLElement, keyword: string): Element | null {
  const word = keyword.toLowerCase(), has = (e: Element) => (e.textContent ?? "").toLowerCase().includes(word);
  return [...page.querySelectorAll("h1,h2,h3,h4,h5,h6")].find(has) ?? [...page.querySelectorAll("strong,b,p,td,li")].find(has) ?? null;
}
