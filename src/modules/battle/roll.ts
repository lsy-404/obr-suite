import type { DieResult } from "../dice/types";

export const DICE = /^[+-]?(\d{0,2}d\d{1,4}|\d{1,4})([+-](\d{0,2}d\d{1,4}|\d{1,4}))*$/i;

export interface Roll { dice: DieResult[]; modifier: number; total: number; expression: string }

const die = (sides: number) => crypto.getRandomValues(new Uint32Array(1))[0] % sides + 1;

export function terms(expression: string): { sign: 1 | -1; count: number; sides: number }[] {
  const clean = expression.replace(/\s/g, "");
  if (!DICE.test(clean)) throw new Error(`骰子写法无效：${expression}`);
  return [...clean.matchAll(/([+-]?)(?:(\d*)d(\d+)|(\d+))/gi)].map(m => ({
    sign: m[1] === "-" ? -1 : 1, count: m[4] ? Number(m[4]) : Math.min(99, Number(m[2] || 1)), sides: m[4] ? 0 : Math.max(1, Number(m[3])),
  }));
}

export function roll(expression: string, crit = false): Roll {
  const dice: DieResult[] = [];
  let modifier = 0;
  for (const t of terms(expression)) {
    if (!t.sides) { modifier += t.sign * t.count; continue; }
    for (let i = 0; i < t.count * (crit ? 2 : 1); i++) dice.push({ type: `d${t.sides}`, value: die(t.sides), ...(t.sign < 0 && { subtract: true }) });
  }
  return { dice, modifier, total: dice.reduce((n, d) => n + (d.subtract ? -d.value : d.value), modifier), expression };
}

export const average = (expression: string): number =>
  terms(expression).reduce((n, t) => n + t.sign * (t.sides ? t.count * (t.sides + 1) / 2 : t.count), 0);

export function d20(advantage: "adv" | "dis" | "none"): { dice: DieResult[]; face: number } {
  const first = die(20);
  if (advantage === "none") return { dice: [{ type: "d20", value: first }], face: first };
  const second = die(20), face = advantage === "adv" ? Math.max(first, second) : Math.min(first, second);
  return { dice: [{ type: "d20", value: face }, { type: "d20", value: first + second - face, loser: true }], face };
}

/** Chance that d20 + bonus reaches target, with natural 1 and 20 fixed when `auto` is set. */
export function chance(need: number, advantage: "adv" | "dis" | "none", auto = true): number {
  const low = auto ? 1 : 0, wins = Math.max(low, Math.min(auto ? 19 : 20, 21 - need)) / 20;
  return advantage === "adv" ? 1 - (1 - wins) ** 2 : advantage === "dis" ? wins ** 2 : wins;
}
