import type { Action } from "./types";

const PATHS = {
  sword: "M14.5 17.5 4 7V4h3l10.5 10.5M13 19l6-6M16 16l4 4",
  bow: "M5 4c9 0 15 6 15 15M5 4l15 15M4 20 15 9M4 20v-4M4 20h4",
  fire: "M12 3c1 4 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 0 2 1 3 2 3 1-2-1-5 1-9z",
  cold: "M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9M9 4l3 3 3-3M9 20l3-3 3 3",
  bolt: "M13 2 5 14h6l-1 8 9-13h-6z",
  drop: "M12 3c4 5 6 8 6 11a6 6 0 0 1-12 0c0-3 2-6 6-11z",
  skull: "M7 17v3h10v-3c2-1 3-3 3-6a8 8 0 0 0-16 0c0 3 1 5 3 6zM9 12h.01M15 12h.01M11 20v-2M13 20v-2",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2",
  star: "m12 3 2.5 6.2 6.5.5-5 4.3 1.6 6.5-5.6-3.6-5.6 3.6L8 14 3 9.700l6.500-.5z",
  heart: "M12 20C5 15 3 12 3 8.500A4.500 4.500 0 0 1 12 7a4.500 4.500 0 0 1 9 1.500c0 3.500-2 6.500-9 11.500z",
  shield: "M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z",
  dash: "M4 7h9M3 12h8M4 17h9M14 6l6 6-6 6",
  leave: "M10 4H5v16h5M9 12h11M16 8l4 4-4 4",
  hide: "M3 3l18 18M10 6c6-1 10 6 10 6l-2.500 3M6 8c-2 2-3 4-3 4s4 6 9 6l3-.5",
  book: "M4 5c3-1 6-1 8 1 2-2 5-2 8-1v14c-3-1-6-1-8 1-2-2-5-2-8-1zM12 6v14",
  bag: "M6 8h12l2 12H4zM9 8V6a3 3 0 0 1 6 0v2",
  scroll: "M6 4h11v13a3 3 0 0 0 3 3H8a3 3 0 0 1-3-3V6M9 8h5M9 12h5",
  target: "M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM12 2v5M12 17v5M2 12h5M17 12h5",
  flask: "M9 3h6M10 3v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3M7.500 15h9",
  gear: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2v4M12 18v4M3.500 7l3.500 2M17 15l3.500 2M20.500 7 17 9M7 15l-3.500 2",
  close: "M6 6l12 12M18 6 6 18",
  back: "M9 6 4 11l5 5M4 11h10a5 5 0 0 1 0 10h-3",
  box: "M4 8l8-4 8 4v9l-8 4-8-4zM4 8l8 4 8-4M12 12v9",
};
export type IconName = keyof typeof PATHS;
export const Icon = ({ name, color }: { name: IconName; color?: string }) => <svg class="i" viewBox="0 0 24 24" style={color ? { color } : undefined}><path d={PATHS[name]} /></svg>;

const ELEMENTS: Record<string, [IconName, string]> = {
  火焰: ["fire", "#f08a3c"], 寒冷: ["cold", "#8fd0ef"], 闪电: ["bolt", "#7fb2ff"], 雷鸣: ["bolt", "#c3a2f0"], 强酸: ["drop", "#a9cf4c"], 毒素: ["drop", "#6fbf6a"],
  黯蚀: ["skull", "#7fc39a"], 光耀: ["sun", "#f5d76a"], 心灵: ["star", "#e58bc6"], 力场: ["star", "#e06a78"],
};

export function actionIcon(a: Action): [IconName, string] {
  if (a.flag) return ({ dash: ["dash", "#d6b06a"], dodge: ["shield", "#d6b06a"], disengage: ["leave", "#d6b06a"], hide: ["hide", "#d6b06a"] } as Record<string, [IconName, string]>)[a.flag];
  if (a.kind === "heal") return a.stock ? ["flask", "#e46a5c"] : ["heart", "#7fc97a"];
  if (a.group === "weapon" && a.kind === "attack") return [a.reach ? "sword" : "bow", "#e4dccb"];
  const element = ELEMENTS[a.damage?.[0]?.type ?? ""];
  return element ?? (a.group === "spell" ? ["star", "#a99be8"] : a.kind === "note" ? ["book", "#a8977d"] : ["target", "#d6b06a"]);
}
export function itemIcon(name: string): IconName {
  return /药|potion|瓶|油/i.test(name) ? "flask" : /弓|弩|箭|矢|bow/i.test(name) ? "bow" : /剑|斧|锤|匕|矛|戟|枪|杖|棍|sword|axe|dagger|staff/i.test(name) ? "sword" : /盾|甲|shield|armor/i.test(name) ? "shield" : /书|卷|典|book|scroll/i.test(name) ? "book" : "box";
}
