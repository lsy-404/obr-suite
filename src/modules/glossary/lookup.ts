import { loadRulebookPage, searchRulebook } from "../search/rulebook";
import { findTerm } from "./terms";

export interface Passage { title: string; path: string; element: HTMLElement }

const pages = new Map<string, Promise<HTMLElement>>();
function load(path: string): Promise<HTMLElement> {
  let page = pages.get(path);
  if (!page) {
    pages.set(path, page = loadRulebookPage(path));
    page.catch(() => pages.delete(path));
  }
  return page;
}

const HEADINGS = "h1,h2,h3,h4,h5,h6";
const level = (e: Element) => /^H[1-6]$/.test(e.tagName) ? Number(e.tagName[1]) : 7;

/** Chinese part of a heading such as "目盲 Blinded【状态】" or "护盾术｜Shield". */
const chinese = (text: string) => text.replace(/【[^】]*】|（[^）]*）|\([^)]*\)/g, "").split(/[｜|]/)[0].trim().replace(/\s*[A-Za-z][A-Za-z0-9 '’,\-/]*$/, "");
const matches = (e: Element, name: string) => chinese(e.textContent ?? "").split("/").some(part => part.replace(/\s/g, "") === name);

function cut(page: HTMLElement, name: string): { title: string; element: HTMLElement } | null {
  const element = document.createElement("div");
  element.className = "rulebook";
  const heading = [...page.querySelectorAll(HEADINGS)].find(e => matches(e, name));
  if (heading) {
    element.append(heading.cloneNode(true));
    for (let next = heading.nextSibling; next && !(next instanceof Element && level(next) <= level(heading)); next = next.nextSibling) element.append(next.cloneNode(true));
    return { title: heading.textContent!.replace(/【[^】]*】/g, "").replace(/\s+/g, " ").trim(), element };
  }
  for (const bold of page.querySelectorAll("strong,b")) {
    const block = bold.closest("p,li,div:not(.rulebook)");
    if (!block || !matches(bold, name) || !block.textContent!.trim().startsWith(bold.textContent!.trim())) continue;
    element.append(block.cloneNode(true));
    if (block.textContent!.trim() === bold.textContent!.trim()) {
      for (let next = block.nextElementSibling; next && !next.querySelector("strong,b") && level(next) > 6; next = next.nextElementSibling) element.append(next.cloneNode(true));
    }
    return { title: bold.textContent!.replace(/\s+/g, " ").trim(), element };
  }
  return null;
}

export async function lookup(term: string): Promise<Passage> {
  const name = (chinese(term) || term).replace(/\s/g, "");
  const known = findTerm(name);
  if (known) {
    const found = cut(await load(known.path), known.heading);
    if (found) return { ...found, path: known.path };
  } else {
    const hits = await searchRulebook(name, AbortSignal.timeout(15_000)).catch(() => { throw new Error("不全书搜索失败，请稍后重试"); });
    for (const path of [...new Set(hits.map(hit => hit.path))].slice(0, 4)) {
      const page = await load(path).catch(() => null);
      const found = page && cut(page, name);
      if (found) return { ...found, path };
      if (page && hits.some(hit => hit.path === path && hit.title.trim() === name)) return { title: name, path, element: page.cloneNode(true) as HTMLElement };
    }
  }
  throw new Error(`不全书里没有找到“${name}”的释义`);
}
