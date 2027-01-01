import { strFromU8, strToU8, unzip, zip, type Unzipped } from "fflate";

type Value = string | number | null | undefined;

export function templateFor(card: any): string {
  const edition = String(card?.meta?.ruleset ?? "").includes("2014") ? "5E" : "5R";
  return `DND${edition}人物卡_悲灵_弗人_枭熊适配版.xlsx`;
}

const ABILITY_KEYS = ["str", "dex", "con", "int", "wis", "cha"];
const ABILITY_NAMES = ["力量", "敏捷", "体质", "智力", "感知", "魅力"];
const SKILL_ROWS: [RegExp, number, number][] = [
  [/运动/, 41, 0], [/特技/, 43, 1], [/巧手/, 44, 1], [/隐匿/, 45, 1], [/调查/, 47, 3], [/奥秘/, 48, 3],
  [/历史/, 49, 3], [/自然/, 50, 3], [/宗教/, 51, 3], [/察觉/, 53, 4], [/洞悉/, 54, 4], [/驯[兽养]/, 55, 4],
  [/医[药疗]/, 56, 4], [/求生|生存/, 57, 4], [/游说/, 59, 5], [/欺瞒/, 60, 5], [/威吓/, 61, 5], [/表演/, 62, 5],
];

const list = (value: any): any[] => (Array.isArray(value) ? value.filter(v => v != null) : []);
const number = (value: any): number | null =>
  value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : Number(value);
const numeric = (value: any): Value => number(value) ?? value;
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

const escapeXml = (text: string) =>
  text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/gu, "")
    .replace(/_x(?=[0-9a-fA-F]{4}_)/g, "_x005F_x")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Excel rejects string literals over 255 characters and formulas over 8192.
function literal(value: string | number): string {
  if (typeof value === "number") return String(value);
  const chunks = value.slice(0, 6000).match(/[\s\S]{1,250}/g) ?? [""];
  return chunks.map(chunk => `"${chunk.replace(/"/g, "\"\"")}"`).join("&");
}

interface Write { value: Value; guard?: string; add?: number }

const columnNumber = (letters: string) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);

const CELL = /<c r="([A-Z]+)\d+"[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g;

function renderCell(ref: string, old: string, write: Write): string {
  const style = /^<c[^>]*?\ss="\d+"/.exec(old)?.[0].match(/\ss="\d+"/)?.[0] ?? "";
  const { value, guard, add } = write;
  const empty = value === null || value === undefined || value === "";
  const open = `<c r="${ref}"${style}`;
  const formula = /<f\b[^>]*?(?:\/>|>[\s\S]*?<\/f>)/.exec(old)?.[0];
  if (!formula) {
    if (empty) return `${open}/>`;
    if (typeof value === "number") return `${open}><v>${value}</v></c>`;
    return `${open} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value.slice(0, 32767))}</t></is></c>`;
  }
  let f = formula;
  const body = /^<f>([\s\S]*)<\/f>$/.exec(formula)?.[1];
  if (body !== undefined && add) f = `<f>${body}+${add}</f>`;
  else if (body !== undefined && guard && !empty) f = `<f>IF(${escapeXml(`${guard},${literal(value)}`)},${body})</f>`;
  const type = typeof value === "number" ? "" : ` t="str"`;
  return `${open}${type}>${f}<v>${empty ? "" : typeof value === "number" ? value : escapeXml(value)}</v></c>`;
}

function patchSheet(xml: string, writes: Map<string, Write>): string {
  const rows = new Map<number, Map<number, [string, Write]>>();
  for (const [ref, write] of writes) {
    const [, column, row] = /^([A-Z]+)(\d+)$/.exec(ref)!;
    if (!rows.has(Number(row))) rows.set(Number(row), new Map());
    rows.get(Number(row))!.set(columnNumber(column), [ref, write]);
  }
  return xml.replace(/<row r="(\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g, (all, r, attrs, body = "") => {
    const pending = rows.get(Number(r));
    if (!pending) return all;
    const cells = new Map<number, string>();
    for (const match of (body as string).matchAll(CELL)) cells.set(columnNumber(match[1]), match[0]);
    for (const [column, [ref, write]] of pending) cells.set(column, renderCell(ref, cells.get(column) ?? "", write));
    const joined = [...cells].sort((a, b) => a[0] - b[0]).map(cell => cell[1]).join("");
    return `<row r="${r}"${attrs}>${joined}</row>`;
  });
}

function sheetPaths(files: Unzipped): Map<string, string> {
  const relations = strFromU8(files["xl/_rels/workbook.xml.rels"]);
  const targets = new Map([...relations.matchAll(/<Relationship\s[^>]*>/g)].map(([tag]) => {
    const target = /\bTarget="([^"]*)"/.exec(tag)![1];
    return [/\bId="([^"]*)"/.exec(tag)![1], target.startsWith("/") ? target.slice(1) : `xl/${target}`];
  }));
  return new Map([...strFromU8(files["xl/workbook.xml"]).matchAll(/<sheet\s[^>]*>/g)].map(([tag]) =>
    [/\bname="([^"]*)"/.exec(tag)![1], targets.get(/\br:id="([^"]*)"/.exec(tag)![1])!]));
}

function prefilled(xml: string, ref: string): boolean {
  return new RegExp(`<c r="${ref}"[^>]*?(?<!/)>(?:(?!</c>)[\\s\\S])*?<(?:v|t)[ >]`).test(xml);
}

function buildWrites(card: any, legacy: boolean, bagXml: string) {
  const main = new Map<string, Write>();
  const back = new Map<string, Write>();
  const bag = new Map<string, Write>();
  const set = (ref: string, value: Value, extra: Omit<Write, "value"> = {}, sheet = main) =>
    void sheet.set(ref, { value, ...extra });

  const identity = card?.identity ?? {};
  const core = card?.core_stats ?? {};
  const background = card?.background ?? {};
  const overflow: string[] = [];
  const spill = (entry: any) => overflow.push([entry.name, entry.description].filter(Boolean).join("："));

  set("E3", identity.character_name ?? identity.display_name);
  set("E4", identity.player);
  set("T6", identity.race?.name);
  set("T7", identity.race?.subrace);
  set("T8", identity.alignment);
  set("T9", identity.faith);

  const classes = list(card?.classes).filter(c => c.name).slice(0, 3);
  for (let i = 0; i < 3; i++) {
    set(`E${6 + i}`, classes[i]?.name);
    set(`I${6 + i}`, classes[i]?.subclass);
    set(`O${6 + i}`, number(classes[i]?.level));
  }
  const level = classes.reduce((sum, c) => sum + (number(c.level) ?? 0), 0);
  const classKey = [0, 1, 2].map(i => `${classes[i]?.name ?? ""}|${number(classes[i]?.level) ?? ""}`).join("|");
  const sameClasses = `$E$6&"|"&$O$6&"|"&$E$7&"|"&$O$7&"|"&$E$8&"|"&$O$8=${literal(classKey)}`;

  const tableBonus = level ? 2 + Math.floor((Math.min(level, 20) - 1) / 4) : 2;
  const proficiency = number(core.proficiency_bonus) ?? tableBonus;
  set("W4", proficiency - tableBonus || null);
  set("S3", proficiency);

  const modifiers = ABILITY_KEYS.map((key, i) => {
    const ability = card?.abilities?.[key] ?? {};
    const row = 13 + i;
    const total = number(ability.total) ?? 10;
    const grown = number(ability.growth) ?? 0;
    const given = number(ability.background) ?? 0;
    const initial = number(ability.initial) ?? total - grown - given - (number(ability.misc) ?? 0);
    const modifier = Math.floor(total / 2) - 5;
    const proficient = !!ability.save?.proficient;
    const base = modifier + (proficient ? proficiency : 0);
    const bonus = number(ability.save?.bonus) ?? base + (number(ability.save?.misc) ?? 0);
    set(`I${row}`, initial);
    set(`K${row}`, given || null);
    set(`M${row}`, grown || null);
    set(`O${row}`, total - initial - given - grown || null);
    set(`F${row}`, total);
    set(`R${row}`, modifier);
    set(`B${row}`, proficient ? "O" : "X");
    set(`W${row}`, bonus - base || null);
    set(`T${row}`, bonus);
    return modifier;
  });

  const skills = SKILL_ROWS.map(([pattern, row, ability]) => {
    const skill = list(card?.skills).find(s => pattern.test(s.name ?? "")) ?? {};
    const factor = skill.proficiency === "expertise" ? 2 : skill.proficiency === "proficient" ? 1 : 0;
    const base = modifiers[ability] + factor * proficiency;
    const total = number(skill.total) ?? base + (number(skill.misc_bonus) ?? 0);
    return { row, factor, base, total, misc: number(skill.misc_bonus) ?? total - base };
  });
  const half = Math.floor(proficiency / 2);
  const unexplained = skills.filter(s => !s.factor && s.total !== s.base + s.misc);
  const jack = unexplained.length > 0 && unexplained.every(s => s.total === s.base + s.misc + half);
  set("H39", jack ? (legacy ? "是" : "O") : (legacy ? "否" : "X"));
  set("X11", null);
  let perception = 0;
  for (const { row, factor, base, total } of skills) {
    const bonus = base + (jack && !factor ? half : 0);
    set(`B${row}`, factor === 2 ? "🅞" : factor ? "O" : "X");
    set(`F${row}`, total - bonus || null);
    set(`I${row}`, total);
    if (row === 53) perception = total;
  }

  const initiative = number(core.initiative) ?? modifiers[1];
  set("G22", initiative - modifiers[1] || null);
  set("D22", initiative);
  const passive = number(core.passive_perception) ?? 10 + perception;
  set("L23", passive, { add: passive - 10 - perception });
  set("AR23", core.size ?? identity.size);
  set("AR24", numeric(core.speed));

  const spellcasting = card?.spellcasting ?? {};
  const rawAbility = core.dc_ability ?? spellcasting.spellcasting_ability;
  const ability: string | null = ABILITY_NAMES[ABILITY_KEYS.indexOf(rawAbility)] ?? rawAbility ?? null;
  const abilityIndex = ABILITY_NAMES.indexOf(ability ?? "");
  set("L24", ability);
  const dc = number(core.dc);
  if (abilityIndex >= 0 && dc !== null) {
    set("G24", dc - 8 - proficiency - modifiers[abilityIndex] || null);
    set("D24", dc);
  } else set("D24", dc, { guard: `$L$24=${literal(ability ?? "")}` });

  const hp = core.hp ?? {};
  const maxHp = number(hp.max);
  if (maxHp !== null) {
    set("BQ1", "否");
    for (const column of ["AX", "AZ", "BB", "BD", "BF", "BH", "BJ", "BL", "BN", "BP"]) {
      set(`${column}3`, null);
      set(`${column}5`, null);
    }
    set("AX3", maxHp - modifiers[2] * level);
    set("AX7", null);
    set("BF7", maxHp);
    set("V22", maxHp);
    const current = number(hp.current) ?? maxHp;
    set("R22", current, current === maxHp ? {} : { guard: sameClasses });
  }
  set("T24", number(hp.temp));
  const dice = core.hit_dice ?? {};
  const diceMax = number(dice.max) ?? level;
  set("U23", diceMax, diceMax === level ? {} : { guard: sameClasses });
  const diceNow = number(dice.current) ?? diceMax;
  set("R23", diceNow, diceNow === diceMax ? {} : { guard: sameClasses });
  set("W23", dice.die_size, { guard: sameClasses });

  ["resistances", "immunities", "advantages"].forEach((key, i) =>
    set(`AE${22 + i}`, list(card?.defenses?.[key]).join("、")));

  const armor = card?.combat?.armor;
  const shield = card?.combat?.shield;
  const cap = number(armor?.dex_bonus_cap);
  const armorType = armor?.equipped ? (cap === 0 ? "重甲" : cap === 2 ? "中甲" : "轻甲") : null;
  const armorGuard = `$L$40=${literal(armorType ?? "")}`;
  const acBase = number(armor?.ac_base);
  set("L40", armorType);
  set("R40", armor?.name);
  set("P40", armor?.attuned ? "是" : null);
  set("U40", null);
  set("AF40", acBase ?? 10, { guard: acBase === null ? undefined : armorGuard });
  set("AI40", cap ?? modifiers[1], { guard: cap === null ? undefined : armorGuard });
  const shieldBonus = number(shield?.ac_bonus);
  set("AP40", shield?.attuned ? "是" : null);
  set("AQ40", shieldBonus);
  set("AS40", shield?.equipped ? "是" : "否");
  const ac = number(core.ac);
  if (ac !== null) {
    set("G23", ac - (acBase ?? 10) - (cap ?? modifiers[1]) - (shield?.equipped ? shieldBonus ?? 0 : 0) || null);
    set("D23", ac);
  }

  const weapons = list(card?.combat?.weapons);
  range(32, 37).forEach((row, i) => {
    const weapon = weapons[i] ?? {};
    const guard = `$B$${row}=""`;
    const damage = /^(.*?)\s*([+-]\s*\d+)?$/s.exec(String(weapon.damage ?? ""))!;
    const attack = typeof weapon.attack_bonus === "number" && weapon.attack_bonus >= 0
      ? `+${weapon.attack_bonus}` : weapon.attack_bonus;
    set(`B${row}`, null);
    set(`L${row}`, null);
    set(`H${row}`, weapon.name);
    set(`W${row}`, weapon.proficient ? "O" : "X");
    set(`${legacy ? "N" : "M"}${row}`, Array.isArray(weapon.properties) ? weapon.properties.join("，") : weapon.properties, { guard });
    set(`Z${row}`, attack === null || attack === undefined ? null : String(attack), { guard });
    set(`AB${row}`, damage[1], { guard });
    set(`AD${row}`, damage[2], { guard });
    set(`AF${row}`, weapon.damage_type, { guard });
    set(`AH${row}`, weapon.extra_damage);
    set(`AL${row}`, weapon.extra_damage_type);
    if (!legacy) {
      set(`AN${row}`, weapon.mastery, { guard });
      set(`AP${row}`, weapon.mastery_effect, { guard });
    }
  });
  weapons.slice(6).forEach(w => spill({ name: w.name, description: w.damage }));

  const abilityRows = [66, 67, 68];
  abilityRows.forEach((row, i) => {
    const chosen = abilityIndex === 3 + i;
    const saveDc = number(spellcasting.save_dc);
    const attack = number(String(spellcasting.attack_bonus ?? "").replace(/^D20/i, "") || null);
    const modifier = modifiers[3 + i];
    set(`E${row}`, chosen && saveDc !== null ? saveDc - 8 - proficiency - modifier || null : null);
    set(`I${row}`, chosen && attack !== null ? attack - proficiency - modifier || null : null);
    const dcShown = chosen && saveDc !== null ? saveDc : 8 + proficiency + modifier;
    const attackShown = chosen && attack !== null ? attack : proficiency + modifier;
    set(`G${row}`, dcShown);
    set(`K${row}`, `D20+${attackShown}`);
  });
  set("F70", number(spellcasting.max_prepared), { guard: sameClasses });

  for (let spellLevel = 1; spellLevel <= 9; spellLevel++) {
    const slot = spellcasting.spell_slots?.[spellLevel];
    const row = 71 + spellLevel;
    set(`E${row}`, number(slot?.current));
    if (slot) set(`H${row}`, number(slot.max), { guard: sameClasses });
  }
  set("F81", number(spellcasting.sorcery_points?.current));
  set("J81", number(spellcasting.sorcery_points?.max), { guard: sameClasses });

  const columns = [["P", "Q"], ["X", "Y"], ["AF", "AG"], ["AN", "AO"]];
  const slots = (column: number, rows: number[]) => rows.map(row => ({ level: columns[column][0] + row, name: columns[column][1] + row }));
  const spellSlots = [0, 1, 2, 3].map(column => slots(column, range(66, column < 2 ? 74 : 82)));
  const cantripSlots = [...slots(0, range(77, 81)), ...slots(1, range(77, 81))];
  for (const slot of [...spellSlots.flat(), ...cantripSlots]) {
    set(slot.name, null);
    set(slot.level, null);
  }
  const place = (spell: any, free: { level: string; name: string }[] | undefined) => {
    const slot = free?.shift();
    if (!slot) return spill(spell);
    set(slot.name, spell.name);
    const spellLevel = number(spell.level);
    set(slot.level, spellLevel === null ? null : String(spellLevel), { guard: `$${slot.name.replace(/(\d+)/, "$$$1")}=${literal(spell.name ?? "")}` });
  };
  list(spellcasting.cantrips_known).forEach(spell => place(spell, cantripSlots));
  list(spellcasting.always_known).forEach(spell => place(spell, spellSlots[0]));
  list(spellcasting.prepared).forEach(spell => {
    const own = spellSlots[number(spell.group) ?? 0];
    place(spell, number(spell.group) && own?.length ? own : spellSlots.slice(1).find(s => s.length));
  });

  const features = card?.features ?? {};
  const fill = (entries: any[], rows: number[], nameColumn: string, textColumn: string, levelColumn?: string, guarded = false) => {
    rows.forEach((row, i) => {
      const entry = entries[i];
      if (!entry) return;
      set(`${nameColumn}${row}`, entry.name);
      set(`${textColumn}${row}`, entry.description);
      if (levelColumn) {
        set(`${levelColumn}${row}`, number(entry.level),
          guarded ? { guard: `$${nameColumn}$${row}=${literal(entry.name ?? "")}` } : {});
      }
    });
    entries.slice(rows.length).forEach(spill);
  };
  const feats = [...list(features.feats), ...(legacy ? list(features.fighting_style_feats) : [])];
  fill(list(features.class_features), range(17, legacy ? 70 : 78), "AX", "BC", "AW", true);
  fill(list(features.race_features), range(3, 16), "BT", "BZ");
  fill(feats, range(19, 30), "BU", "BZ", "BT");
  if (!legacy) fill(list(features.fighting_style_feats), range(33, 37), "BT", "BZ");
  fill(list(features.special_abilities), legacy ? range(33, 38) : range(40, 45), "BT", "BZ");

  const groups = [["B", "F", "J", "M", "O"], ["Q", "U", "Y", "AB", "AD"], ["AF", "AJ", "AN", "AQ", "AS"]];
  const resources = list(card?.special_resources);
  const resourceSlots = groups.flatMap(group => range(26, 29).map(row => group.map(column => column + row)));
  resourceSlots.forEach(([name, text, now, max, recovery], i) => {
    const resource = resources[i];
    if (!resource) return;
    set(name, resource.name);
    set(text, resource.description);
    set(now, number(resource.current));
    set(max, number(resource.max));
    set(recovery, resource.recovery);
  });
  resources.slice(resourceSlots.length).forEach(spill);

  const inventory = card?.inventory ?? {};
  const wondrous = list(inventory.wondrous_items);
  const consumables = list(inventory.consumables);
  range(42, 51).forEach((row, i) => {
    const item = wondrous[i];
    if (!item) return;
    set(`L${row}`, item.name);
    set(`P${row}`, item.attuned ? "是" : null);
    set(`R${row}`, item.rarity);
    set(`U${row}`, item.slot);
    set(`W${row}`, item.description);
  });
  range(53, 57).forEach((row, i) => {
    const item = consumables[i];
    if (!item) return;
    set(`L${row}`, item.name);
    set(`R${row}`, item.rarity);
    set(`U${row}`, item.description);
    set(`AP${row}`, number(item.quantity));
  });
  [...wondrous.slice(10), ...consumables.slice(5)].forEach(spill);

  const wallet = inventory.currency?.wallet ?? inventory.coins ?? inventory.currency ?? {};
  const coin = (key: string) => number(wallet[key]) ?? 0;
  (["gp", "pp", "ep", "sp", "cp"] as const).forEach((key, i) =>
    set(["AI59", "AP59", "AI60", "AI61", "AI62"][i], coin(key) || null));
  const totalGp = coin("pp") * 10 + coin("ep") / 2 + coin("gp") + coin("sp") / 10 + coin("cp") / 100;
  const totalRaw: string = inventory.currency?.total_gp_raw ?? `${totalGp}GP`;
  const purse = ["gp", "pp", "ep", "sp", "cp"].map(key => coin(key) || "").join("|");
  set("AN61", totalRaw, parseFloat(totalRaw) === totalGp ? {}
    : { guard: `$AI$59&"|"&$AP$59&"|"&$AI$60&"|"&$AI$61&"|"&$AI$62=${literal(purse)}` });
  const load = inventory.encumbrance ?? {};
  const loadCells: [string, unknown][] = legacy
    ? [["L60", load.equipment_weight], ["O60", load.pack1_weight], ["R60", load.pack2_weight], ["V60", load.total_weight],
      ["L62", load.light_threshold], ["O62", load.heavy_threshold], ["R62", load.overloaded_threshold],
      ["V62", load.max_capacity]]
    : [["L60", load.equipment_weight], ["P60", load.pack1_weight], ["T60", load.pack2_weight],
      ["Y60", load.total_weight], ["Y62", load.max_capacity]];
  for (const [ref, value] of loadCells) if (number(value) !== null) set(ref, number(value));

  const left = legacy ? ["B", "G", "S", "V"] : ["B", "F", "S", "V"];
  const right = ["Y", legacy ? "AD" : "AC", "AP", "AS"];
  const packs = (legacy
    ? [["背包 1", left, 5], ["背包 2", right, 5], ["次元袋 1", left, 29], ["次元袋 2", right, 29]]
    : [["背包 1", right, 5], ["背包 2", left, 29], ["次元袋 1", right, 29]]) as [string, string[], number][];
  const free = packs.map(([label, cells, from]) => ({
    label, cells,
    rows: range(from, from + 20).filter(row => !prefilled(bagXml, cells[0] + row)),
  }));
  const pending: any[] = list(inventory.items);
  const put = (cells: string[], row: number, item: any) =>
    [item.name, item.description, numeric(item.weight), number(item.quantity)]
      .forEach((value, i) => set(cells[i] + row, value, {}, bag));
  for (const container of list(inventory.containers)) {
    const pack = free.find(p => p.label === container.label);
    for (const item of list(container.items)) {
      if (!pack?.rows.length) pending.push(item);
      else {
        const at = pack.rows.findIndex(row => row >= item.row);
        put(pack.cells, pack.rows.splice(Math.max(at, 0), 1)[0], item);
      }
    }
  }
  for (const item of pending) {
    const pack = free.find(p => p.rows.length);
    if (pack) put(pack.cells, pack.rows.shift()!, item);
    else spill(item);
  }

  const backgroundName = background.background_name ?? identity.background;
  const write = (ref: string, value: Value, extra: Omit<Write, "value"> = {}) => set(ref, value, extra, back);
  write("E5", identity.hometown);
  write("E6", backgroundName);
  write("E8", numeric(identity.age));
  write("K8", identity.height);
  write("E9", identity.gender);
  write("K9", identity.weight);
  write("B12", background.appearance);
  write("S11", background.personality);
  write("S12", background.traits);
  write("S13", background.ideals);
  write("S14", background.bonds);
  write("S15", background.flaws);
  write("S17", background.story);
  write("AP4", background.description, { guard: `$E$6=${literal(backgroundName ?? "")}` });
  const spread = (values: any[], rows: number[]) => {
    const cells = rows.flatMap(row => [`B${row}`, `H${row}`]);
    cells.forEach((cell, i) => write(cell, i === cells.length - 1 ? values.slice(i).join("、") : values[i]));
  };
  spread(list(identity.languages), range(24, legacy ? 28 : 29));
  spread(list(identity.tool_proficiencies), legacy ? range(30, 35) : range(31, 36));

  if (overflow.length) set(legacy ? "BC72" : "BL80", overflow.join("\n"));

  return { main, back, bag };
}

export async function cardToXlsx(card: any, template: Uint8Array): Promise<Uint8Array> {
  const files = await new Promise<Unzipped>((resolve, reject) =>
    unzip(template, (error, data) => (error ? reject(error) : resolve(data))));
  const paths = sheetPaths(files);
  const legacy = !paths.has("起源");
  const bagPath = paths.get("背包")!;
  const { main, back, bag } = buildWrites(card, legacy, strFromU8(files[bagPath]));
  for (const [path, writes] of [
    [paths.get("主要")!, main], [paths.get(legacy ? "背景" : "起源")!, back], [bagPath, bag],
  ] as const) {
    files[path] = strToU8(patchSheet(strFromU8(files[path]), writes));
  }
  // Cached values of untouched formulas are stale until the workbook is recalculated.
  files["xl/workbook.xml"] = strToU8(strFromU8(files["xl/workbook.xml"]).replace("<calcPr ", "<calcPr fullCalcOnLoad=\"1\" "));
  return new Promise((resolve, reject) => zip(files, (error, data) => (error ? reject(error) : resolve(data))));
}

export async function downloadXlsx(card: any): Promise<void> {
  const { assetUrl } = await import("../../asset-base");
  const response = await fetch(assetUrl(templateFor(card)));
  if (!response.ok) throw new Error(`模板下载失败：${response.status}`);
  const bytes = await cardToXlsx(card, new Uint8Array(await response.arrayBuffer()));
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>],
    { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const link = document.createElement("a");
  const name = String(card?.identity?.character_name ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim();
  link.href = url;
  link.download = `${name || "character"}.xlsx`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
