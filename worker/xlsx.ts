const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const MAX_ENTRIES = 2000;
const BAD_FILE = "无法读取该文件：不是有效的 xlsx 文件";
const BAD_TEMPLATE = "无法识别的人物卡模板：仅支持 DND 5E / 5E2024 中文人物卡模板";
const TOO_LARGE = "xlsx 文件解压后体积或条目数超出限制";

type ReadEntry = (name: string) => Promise<string | null>;

function openZip(bytes: Uint8Array): ReadEntry {
  if (bytes.length > MAX_TOTAL_BYTES) throw new Error(TOO_LARGE);
  if (bytes.length < 22) throw new Error(BAD_FILE);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  let eocd = bytes.length - 22;
  const floor = Math.max(0, bytes.length - 65557);
  while (eocd >= floor && view.getUint32(eocd, true) !== 0x06054b50) eocd--;
  if (eocd < floor) throw new Error(BAD_FILE);
  const count = view.getUint16(eocd + 10, true);
  if (count > MAX_ENTRIES) throw new Error(TOO_LARGE);

  const entries = new Map<string, { method: number; packed: number; size: number; local: number }>();
  let offset = view.getUint32(eocd + 16, true);
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > eocd || view.getUint32(offset, true) !== 0x02014b50) throw new Error(BAD_FILE);
    const size = view.getUint32(offset + 24, true);
    total += size;
    if (total > MAX_TOTAL_BYTES) throw new Error(TOO_LARGE);
    const nameLength = view.getUint16(offset + 28, true);
    entries.set(decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength)), {
      method: view.getUint16(offset + 10, true),
      packed: view.getUint32(offset + 20, true),
      size,
      local: view.getUint32(offset + 42, true),
    });
    offset += 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
  }

  return async name => {
    const entry = entries.get(name);
    if (!entry) return null;
    const { local, packed, size, method } = entry;
    if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) throw new Error(BAD_FILE);
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (start + packed > bytes.length) throw new Error(BAD_FILE);
    const data = bytes.subarray(start, start + packed);
    let output: Uint8Array;
    if (method === 0) output = data;
    else if (method === 8) output = await inflate(data, size);
    else throw new Error(BAD_FILE);
    const xml = decoder.decode(output);
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error(BAD_FILE);
    const prefix = /<([A-Za-z_][\w.-]*):(?:workbook|worksheet|sst)[\s>]/.exec(xml.slice(0, 500))?.[1];
    return prefix ? xml.replace(new RegExp(`<(/?)${prefix}:`, "g"), "<$1") : xml;
  };
}

async function inflate(data: Uint8Array, size: number): Promise<Uint8Array> {
  const input = new Uint8Array(data.length);
  input.set(data);
  const reader = new Blob([input]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const output = new Uint8Array(size);
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (length + value.length > size) {
      await reader.cancel();
      throw new Error(TOO_LARGE);
    }
    output.set(value, length);
    length += value.length;
  }
  if (length !== size) throw new Error(BAD_FILE);
  return output;
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: "\"", apos: "'" };

function unescapeXml(text: string): string {
  if (text.includes("\r")) text = text.replace(/\r\n?/g, "\n");
  if (text.includes("&")) {
    text = text.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(\w+));/g, (all, hex, dec, named) => {
      if (named) return ENTITIES[named] ?? all;
      const code = parseInt(hex ?? dec, hex ? 16 : 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    });
  }
  return text.includes("_x")
    ? text.replace(/_x([0-9a-fA-F]{4})_/g, (_, hex) => (hex === "000D" ? "" : String.fromCharCode(parseInt(hex, 16))))
    : text;
}

function richText(xml: string): string {
  const visible = xml.includes("<rPh") ? xml.replace(/<rPh[\s>][\s\S]*?<\/rPh>/g, "") : xml;
  let text = "";
  for (const match of visible.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) text += match[1];
  return unescapeXml(text);
}

function sharedStrings(xml: string): (index: number) => string {
  const items: string[] = xml.match(/<si(?:\/>|>[\s\S]*?<\/si>)/g) ?? [];
  const cache = new Map<number, string>();
  return index => {
    let text = cache.get(index);
    if (text === undefined) cache.set(index, (text = richText(items[index] ?? "")));
    return text;
  };
}

function columnNumber(letters: string): number {
  let n = 0;
  for (let i = 0; i < letters.length; i++) n = n * 26 + letters.charCodeAt(i) - 64;
  return n;
}

interface Label { row: number; col: number; text: string }

class Sheet {
  private cells = new Map<number, { type: string; raw: string }>();
  private spans = new Map<number, number>();
  private index: Label[] | undefined;
  maxRow = 0;

  constructor(xml: string, private shared: (index: number) => string) {
    for (const match of xml.matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const body = match[2];
      if (!body) continue;
      const ref = /\br="([A-Z]{1,3})(\d{1,7})"/.exec(match[1]);
      if (!ref) continue;
      const type = /\bt="(\w+)"/.exec(match[1])?.[1] ?? "";
      if (type === "e") continue;
      const raw = type === "inlineStr" ? body : /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body)?.[1];
      if (raw === undefined || raw === "") continue;
      const row = Number(ref[2]);
      this.cells.set(row * 20000 + columnNumber(ref[1]), { type, raw });
      if (row > this.maxRow) this.maxRow = row;
    }
    for (const match of xml.matchAll(/<mergeCell ref="([A-Z]+)(\d+):([A-Z]+)\d+"/g)) {
      this.spans.set(Number(match[2]) * 20000 + columnNumber(match[1]), columnNumber(match[3]));
    }
  }

  get(row: number, col: number): string | null {
    const cell = this.cells.get(row * 20000 + col);
    if (!cell) return null;
    const text = cell.type === "s" ? this.shared(Number(cell.raw))
      : cell.type === "inlineStr" ? richText(cell.raw) : unescapeXml(cell.raw);
    return text.trim() || null;
  }

  num(row: number, col: number): number | null {
    return toNumber(this.get(row, col));
  }

  end(row: number, col: number): number {
    return this.spans.get(row * 20000 + col) ?? col;
  }

  merged(row: number, col: number): boolean {
    return this.spans.has(row * 20000 + col);
  }

  labels(): Label[] {
    if (!this.index) {
      this.index = [];
      for (const key of this.cells.keys()) {
        const row = Math.floor(key / 20000), col = key % 20000;
        const text = this.get(row, col);
        if (text && text.length <= 24) this.index.push({ row, col, text });
      }
      this.index.sort((a, b) => a.row - b.row || a.col - b.col);
    }
    return this.index;
  }

  find(text: string | RegExp, where: (label: Label) => boolean = () => true): Label | undefined {
    return this.labels().find(label =>
      (typeof text === "string" ? label.text === text : text.test(label.text)) && where(label));
  }

  need(text: string | RegExp, where?: (label: Label) => boolean): Label {
    const label = this.find(text, where);
    if (!label) throw new Error(BAD_TEMPLATE);
    return label;
  }

  row(row: number): Label[] {
    return this.labels().filter(label => label.row === row);
  }

  right(label: Label | undefined): string | null {
    return label ? this.get(label.row, this.end(label.row, label.col) + 1) : null;
  }

  below(label: Label | undefined): string | null {
    return label ? this.get(label.row + 1, label.col) : null;
  }

  values(row: number, from: number, to: number): string[] {
    const out: string[] = [];
    for (let col = from; col < to; col++) {
      const value = this.get(row, col);
      if (value !== null && !["<", ">", "×"].includes(value)) out.push(value);
    }
    return out;
  }

  first(row: number, from: number, to: number): string | null {
    return this.values(row, from, to)[0] ?? null;
  }
}

function toNumber(value: string | null): number | null {
  if (value === null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

const numberOrText = (value: string | null): number | string | null => toNumber(value) ?? value;
const isYes = (value: string | null): boolean => value !== null && /^(是|O|✓|√|yes|true|1)$/i.test(value);
const splitList = (value: string | null): string[] =>
  value ? value.split(/[、，,;；\n/]+/).map(part => part.trim()).filter(part => part && part !== "-") : [];

function headerColumns(sheet: Sheet, row: number, from = 1, to = 20000) {
  const headers = sheet.row(row).filter(label => label.col >= from && label.col < to);
  return (name: string | RegExp, nth = 0) => {
    const matches = headers.filter(h => (typeof name === "string" ? h.text === name : name.test(h.text)));
    const header = matches[nth];
    if (!header) return null;
    const next = headers.find(h => h.col > header.col);
    return { from: header.col, to: next ? next.col : Math.min(to, sheet.end(row, header.col) + 1) };
  };
}

type Columns = ReturnType<typeof headerColumns>;

function cellIn(sheet: Sheet, row: number, span: ReturnType<Columns>): string | null {
  return span ? sheet.first(row, span.from, span.to) : null;
}

const ABILITIES = [["str", "力量"], ["dex", "敏捷"], ["con", "体质"], ["int", "智力"], ["wis", "感知"], ["cha", "魅力"]] as const;

const SKILLS: [string, string, RegExp?][] = [
  ["运动", "str"], ["特技", "dex"], ["巧手", "dex"], ["隐匿", "dex"], ["调查", "int"], ["奥秘", "int"],
  ["历史", "int"], ["自然", "int"], ["宗教", "int"], ["察觉", "wis"], ["洞悉", "wis"],
  ["驯兽", "wis", /^驯[兽养]$/], ["医药", "wis"], ["求生", "wis", /^(求生|生存)$/], ["游说", "cha"],
  ["欺瞒", "cha"], ["威吓", "cha"], ["表演", "cha"],
];

function readIdentity(main: Sheet, bg: Sheet) {
  const raceRow = main.need("主职业", l => l.col === 2).row;
  const field = (text: string) => main.right(main.find(text, l => l.row >= raceRow && l.row <= raceRow + 3 && l.col > 15));
  const name = main.right(main.need("角色名", l => l.col === 2));
  const languageTitle = bg.need("语言", l => l.col === 2);
  const toolTitle = bg.need("熟练工具", l => l.col === 2);
  const listed = (from: number, to: number) => {
    const out: string[] = [];
    for (let row = from; row < to; row++) out.push(...bg.values(row, 2, 14).flatMap(splitList));
    return [...new Set(out)];
  };
  return {
    character_name: name,
    display_name: name,
    player: main.right(main.find("玩家", l => l.col === 2)),
    race: { name: field("种族"), subrace: field("亚种") },
    alignment: field("阵营"),
    faith: field("信仰"),
    age: numberOrText(bg.right(bg.find("年龄"))),
    gender: bg.right(bg.find("性别")),
    height: bg.right(bg.find("身高")),
    weight: bg.right(bg.find("体重")),
    hometown: bg.right(bg.find("故乡")),
    languages: listed(languageTitle.row + 1, toolTitle.row),
    tool_proficiencies: listed(toolTitle.row + 1, toolTitle.row + 9),
  };
}

function readClasses(main: Sheet) {
  const first = main.need("主职业", l => l.col === 2).row;
  const columns = headerColumns(main, first - 1);
  return ["主职", "兼职1", "兼职2"].map((role, i) => {
    const name = cellIn(main, first + i, columns("主职"));
    return {
      role,
      name,
      subclass: cellIn(main, first + i, columns("子职")),
      level: name ? toNumber(cellIn(main, first + i, columns("Lv"))) : null,
    };
  });
}

function readAbilities(main: Sheet) {
  const header = main.need("初始值").row;
  const columns = headerColumns(main, header, 1, main.need("战斗", l => l.col === 2).col + 25);
  const spans = {
    prof: columns("熟练"), total: columns("总值"), initial: columns("初始值"), background: columns(/^(种族|背景)$/),
    growth: columns("成长"), misc: columns("修正"), modifier: columns("调整值"), save: columns("豁免"), saveMisc: columns("修正", 1),
  };
  const read = (row: number, span: ReturnType<Columns>) => toNumber(cellIn(main, row, span));
  return Object.fromEntries(ABILITIES.map(([key, label]) => {
    const row = main.need(label, l => l.col === 3 && l.row > header).row;
    return [key, {
      total: read(row, spans.total),
      initial: read(row, spans.initial),
      background: read(row, spans.background) ?? 0,
      growth: read(row, spans.growth) ?? 0,
      misc: read(row, spans.misc) ?? 0,
      modifier: read(row, spans.modifier),
      save: {
        proficient: ["O", "🅞"].includes(cellIn(main, row, spans.prof) ?? ""),
        bonus: read(row, spans.save),
        misc: read(row, spans.saveMisc) ?? 0,
      },
    }];
  }));
}

function readSkills(main: Sheet) {
  const title = main.need("技能", l => l.col === 2).row;
  const columns = headerColumns(main, title + 2, 1, main.need(/^护甲(类型)?$/, l => l.row > title).col);
  const total = columns("总值"), misc = columns("修正"), prof = columns("熟练");
  return SKILLS.map(([name, ability, pattern]) => {
    const row = main.need(pattern ?? name, l => l.col === 3 && l.row > title).row;
    const mark = cellIn(main, row, prof);
    return {
      name,
      ability,
      proficiency: mark === "🅞" ? "expertise" : mark === "O" ? "proficient" : "none",
      total: toNumber(cellIn(main, row, total)),
      misc_bonus: toNumber(cellIn(main, row, misc)) ?? 0,
    };
  });
}

function fraction(main: Sheet, label: Label | undefined) {
  if (!label) return { current: null, max: null };
  const slash = main.find("/", l => l.row === label.row && l.col > label.col);
  return { current: toNumber(main.right(label)), max: toNumber(main.right(slash)) };
}

function readCoreStats(main: Sheet) {
  const colB = (text: string) => main.find(text, l => l.col === 2);
  const dc = main.need("DC", l => l.col === 2);
  const hitDie = main.need("HD", l => l.row < dc.row + 1);
  const hitDieMax = main.find("/", l => l.row === hitDie.row && l.col > hitDie.col);
  return {
    proficiency_bonus: toNumber(main.right(main.find("熟练", l => l.row < 5))),
    initiative: toNumber(main.right(colB("先攻"))),
    ac: toNumber(main.right(colB("AC"))),
    dc: toNumber(main.right(dc)),
    dc_ability: main.right(main.find("属性", l => l.row === dc.row)),
    passive_perception: toNumber(main.right(main.find("被察"))),
    speed: numberOrText(main.right(main.find("速度", l => l.row >= dc.row - 2 && l.row <= dc.row + 1))),
    size: main.right(main.find("体型", l => l.row >= dc.row - 2 && l.row <= dc.row + 1)),
    hp: {
      ...fraction(main, main.find("HP", l => l.row < dc.row)),
      temp: toNumber(main.right(main.find("临时生命"))) ?? 0,
    },
    hit_dice: {
      ...fraction(main, hitDie),
      die_size: hitDieMax ? main.get(hitDie.row, main.end(hitDie.row, main.end(hitDie.row, hitDieMax.col) + 1) + 1) : null,
    },
  };
}

function readDefenses(main: Sheet) {
  const list = (text: string) => splitList(main.right(main.find(text, l => l.col > 20 && l.row < 30)));
  return { resistances: list("抗性"), immunities: list("免疫"), advantages: list("优势"), disadvantages: list("劣势") };
}

function readCombat(main: Sheet) {
  const weaponHeader = main.need("加值", l => l.col < 20).row;
  const skillRow = main.need("技能", l => l.col === 2).row;
  const columns = headerColumns(main, weaponHeader);
  const bonus = columns("加值"), proficient = columns("熟练"), attack = columns("攻击骰"), damage = columns("伤害骰");
  const extra = columns(/^(额外|附加)伤害骰?$/), extraType = columns("类型", 1), type = columns("类型");
  const fallbackExtra = columns("额外伤害", 1), fallbackType = columns("类型", 2);
  const mastery = columns("精通"), effect = columns("效果");
  const weapons = [];
  for (let row = weaponHeader + 1; row < skillRow; row++) {
    const custom = cellIn(main, row, columns("武器名称") ?? columns("名称"));
    const name = custom ?? cellIn(main, row, columns(/^武器(类型)?$/));
    if (!name || name === "-") continue;
    const attackBonus = attack ? main.values(row, attack.from, attack.to).filter(v => v !== "D20").join("") : "";
    const extraDamage = cellIn(main, row, extra);
    weapons.push({
      name,
      proficient: ["O", "🅞"].includes(cellIn(main, row, proficient) ?? ""),
      attack_bonus: attackBonus || null,
      damage: damage ? main.values(row, damage.from, damage.to).join("") || null : null,
      damage_type: cellIn(main, row, type),
      extra_damage: extraDamage ?? cellIn(main, row, fallbackExtra),
      extra_damage_type: cellIn(main, row, extraDamage ? extraType : fallbackType),
      mastery: cellIn(main, row, mastery),
      mastery_effect: cellIn(main, row, effect),
      weight: null,
      ammo_type: null,
      properties: bonus && proficient ? main.first(row, bonus.from + 1, proficient.from) : null,
    });
  }

  const gearTitle = main.need(/^护甲(类型)?$/, l => l.row > skillRow);
  const gear = headerColumns(main, gearTitle.row, gearTitle.col);
  const row = gearTitle.row + 1;
  const armorType = main.get(row, gearTitle.col);
  const armorName = cellIn(main, row, gear("名称"));
  const dex = gear("敏捷加值");
  return {
    armor: {
      name: armorName,
      ac_base: toNumber(cellIn(main, row, gear("AC"))),
      dex_bonus_cap: dex ? toNumber(main.values(row, dex.from, dex.to).filter(v => v !== "+")[0] ?? null) : null,
      attuned: isYes(cellIn(main, row, gear("同调"))),
      weight: null,
      equipped: armorName !== null || armorType !== null,
    },
    shield: {
      ac_bonus: toNumber(cellIn(main, row, gear("AC", 1))),
      attuned: isYes(cellIn(main, row, gear("同调", 1))),
      equipped: isYes(cellIn(main, row, gear("着装"))),
    },
    weapons,
    other_equipment: [],
  };
}

const SPELL_META = [
  ["school", "学派"], ["casting_time", "施法时间"], ["range", "施法距离"], ["duration", "持续时间"],
] as const;

async function spellLibrary(load: () => Promise<Sheet | null>, names: Set<string>) {
  const found = new Map<string, { level: number | null; description: string | null; meta: Record<string, unknown> }>();
  const sheet = names.size ? await load() : null;
  if (!sheet) return found;
  const headers = new Map<string, number>();
  for (let col = 1; col <= 40; col++) {
    const text = sheet.get(2, col);
    if (text) headers.set(text.split(/\s/)[0], col);
  }
  const nameCol = headers.get("法术名") ?? 1;
  for (let row = 3; row <= sheet.maxRow; row++) {
    const name = sheet.get(row, nameCol);
    if (!name || !names.has(name) || found.has(name)) continue;
    const text = (header: string) => (headers.has(header) ? sheet.get(row, headers.get(header)!) : null);
    found.set(name, {
      level: toNumber(text("环阶")),
      description: text("法术详述"),
      meta: {
        ...Object.fromEntries(SPELL_META.map(([key, header]) => [key, text(header)])),
        components: ["V", "S", "M"].filter(header => text(header) !== null).join("/") || null,
        concentration: text("专注") !== null,
        ritual: text("仪式") !== null,
        english: text("英文名"),
        source: text("出处"),
      },
    });
  }
  return found;
}

async function readSpellcasting(main: Sheet, ability: string | null, loadLibrary: () => Promise<Sheet | null>) {
  const keyTitle = main.need("关键属性", l => l.col === 2);
  const keyColumns = headerColumns(main, keyTitle.row, 1, main.need("Lv", l => l.row === keyTitle.row).col);
  const keyRow = ability
    ? main.find(ability, l => l.col === 2 && l.row > keyTitle.row && l.row <= keyTitle.row + 3)?.row
    : undefined;
  const cantripTitle = main.need("已知戏法").row;
  const freeTitle = main.need("无消耗法术");
  const end = main.find("法术简易速查")?.row ?? cantripTitle + 8;

  const picks: { list: "always_known" | "cantrips_known" | "prepared"; name: string; level: number | null; group?: number }[] = [];
  const collect = (headerRow: number, from: number, to: (column: number) => number, list: (column: number) => typeof picks[number]["list"]) => {
    const names = main.row(headerRow).filter(l => l.text === "法术名称" && l.col >= from);
    names.forEach((header, column) => {
      const levelHeader = main.row(headerRow).filter(l => l.text === "Lv" && l.col < header.col).pop();
      for (let row = headerRow + 1; row < to(column); row++) {
        const name = main.get(row, header.col);
        if (!name || name === "-") continue;
        const kind = list(column);
        picks.push({
          list: kind,
          name,
          level: levelHeader ? toNumber((main.get(row, levelHeader.col) ?? "").match(/\d+/)?.[0] ?? null) : null,
          ...(kind === "prepared" ? { group: column } : {}),
        });
      }
    });
  };
  collect(keyTitle.row, freeTitle.col, column => (column < 2 ? cantripTitle : end), column => (column ? "prepared" : "always_known"));
  collect(cantripTitle + 1, freeTitle.col, () => end, () => "cantrips_known");

  const library = await spellLibrary(loadLibrary, new Set(picks.map(p => p.name)));
  const lists = { always_known: [] as object[], cantrips_known: [] as object[], prepared: [] as object[] };
  for (const { list, name, level, group } of picks) {
    const known = library.get(name);
    lists[list].push({
      level: level ?? known?.level ?? (list === "cantrips_known" ? 0 : null),
      name,
      ...(group === undefined ? {} : { group }),
      description: known?.description ?? null,
      meta: known?.meta ?? null,
    });
  }

  const slotHeader = main.need("环阶", l => l.col === 2);
  const slotColumns = headerColumns(main, slotHeader.row, 1, freeTitle.col);
  const slotSpan = slotColumns("法术位");
  const spell_slots: Record<string, { current: number | null; max: number }> = {};
  for (let row = slotHeader.row + 1; row <= slotHeader.row + 9; row++) {
    const level = main.num(row, slotHeader.col);
    const slash = main.find("/", l => l.row === row && l.col < freeTitle.col);
    if (level === null || !slash || !slotSpan) continue;
    const max = toNumber(main.get(row, main.end(row, slash.col) + 1));
    if (max) spell_slots[level] = { current: toNumber(main.first(row, slotSpan.from, slash.col)), max };
  }

  const points = fraction(main, main.find("法术值", l => l.col === 2 && l.row > slotHeader.row));
  const prepareTitle = main.find(/准备.*数量$/, l => l.row > keyTitle.row && l.col < freeTitle.col);
  return {
    spellcasting_ability: keyRow ? ability : null,
    save_dc: keyRow ? toNumber(cellIn(main, keyRow, keyColumns("法术DC"))) : null,
    attack_bonus: keyRow ? cellIn(main, keyRow, keyColumns("法术攻击骰")) : null,
    max_prepared: toNumber(main.below(prepareTitle)),
    spell_slots,
    sorcery_points: points.max ? points : { current: points.current, max: null },
    ...lists,
  };
}

function readFeatures(main: Sheet) {
  const tableColumn = main.need("种族特性").col;
  const titles = main.labels().filter(l => l.col === tableColumn
    && /^(种族特性|专长|战斗风格专长|特殊能力|寻获魔宠速查|概览|特质)$/.test(l.text));
  const table = (title: string) => {
    const at = titles.findIndex(l => l.text === title);
    if (at < 0) return [];
    const header = titles[at].row + 1;
    const columns = headerColumns(main, header, tableColumn);
    const name = columns("名称"), description = columns("描述"), level = columns("Lv");
    const stop = titles[at + 1]?.row ?? header + 20;
    const out = [];
    for (let row = header + 1; row < stop; row++) {
      const value = cellIn(main, row, name);
      const text = cellIn(main, row, description);
      if (!value || value === "-" || (text === null && /^(生物种类|体型|速度)$/.test(value))) continue;
      out.push({
        name: value,
        description: text,
        ...(level ? { level: toNumber(cellIn(main, row, level)) } : {}),
      });
    }
    return out;
  };

  const class_features = [];
  const anchor = main.find(/^(护甲|豁免)熟练$/);
  if (anchor) {
    const stop = main.find("笔记", l => l.row > anchor.row)?.row ?? anchor.row + 60;
    for (let row = anchor.row; row < stop; row++) {
      const name = main.get(row, anchor.col);
      if (!name || name === "-" || /(熟练|受训)$|^起始装备$|^名称$/.test(name)) continue;
      class_features.push({
        name,
        description: main.get(row, main.end(row, anchor.col) + 1),
        level: main.num(row, anchor.col - 1),
      });
    }
  }
  return {
    class_features,
    race_features: table("种族特性"),
    feats: table("专长"),
    fighting_style_feats: table("战斗风格专长"),
    special_abilities: table("特殊能力"),
  };
}

function readSpecialResources(main: Sheet) {
  const header = main.need("名称", l => l.col === 2 && l.row < main.need("武器", w => w.col === 2).row);
  const end = main.need("武器", l => l.col === 2 && l.row > header.row).row;
  const starts = main.row(header.row).filter(l => l.text === "名称");
  const out = [];
  for (let i = 0; i < starts.length; i++) {
    const columns = headerColumns(main, header.row, starts[i].col, starts[i + 1]?.col ?? main.end(1, 1) + 1);
    for (let row = header.row + 1; row < end; row++) {
      const name = cellIn(main, row, columns("名称"));
      const description = cellIn(main, row, columns("描述"));
      const max = toNumber(cellIn(main, row, columns("Max")));
      if (!name || (name === "特殊能力" && description === null && max === null)) continue;
      out.push({ name, description, current: toNumber(cellIn(main, row, columns("Now"))), max, recovery: cellIn(main, row, columns("回复")) });
    }
  }
  return out;
}

function readBackground(bg: Sheet) {
  const field = (text: string) => bg.right(bg.find(text));
  const personality = bg.find("个性");
  return {
    background_name: bg.right(bg.find("背景", l => l.col === 2)),
    personality: bg.right(personality),
    appearance: bg.below(bg.find("人物形象")),
    traits: personality ? bg.get(personality.row + 1, bg.end(personality.row, personality.col) + 1) : null,
    ideals: field("理念"),
    bonds: field("羁绊"),
    flaws: field("缺陷"),
    story: field("背景故事"),
    description: bg.below(bg.find(/^背景(特性|描述)$/)),
  };
}

function readContainers(bag: Sheet) {
  const titles = bag.labels().filter(l => /^(背包\s*\d|次元袋$)/.test(l.text) && bag.merged(l.row, l.col));
  let dimensional = 0;
  return titles.flatMap(title => {
    const header = title.row + 1;
    const rightEdge = titles.find(t => t.row === title.row && t.col > title.col)?.col ?? 20000;
    const columns = headerColumns(bag, header, title.col, rightEdge);
    const name = columns("名称"), desc = columns("描述"), weight = columns("lb"), qty = columns("数量");
    if (!name || !desc || !weight || !qty) return [];
    const label = /次元袋/.test(title.text) ? `次元袋 ${++dimensional}` : `背包 ${title.text.match(/\d/)![0]}`;
    const items = [];
    const nextTitle = titles.find(t => t.col === title.col && t.row > title.row)?.row;
    const last = Math.min(header + 21, nextTitle ? nextTitle - 2 : header + 21);
    for (let row = header + 1; row <= last; row++) {
      const value = bag.get(row, name.from);
      if (!value || value === "名称") continue;
      items.push({
        row,
        name: value,
        description: cellIn(bag, row, desc),
        weight: cellIn(bag, row, weight),
        quantity: toNumber(cellIn(bag, row, qty)),
      });
    }
    const letters = (col: number): string => (col > 26 ? letters(Math.floor((col - 1) / 26)) : "") + String.fromCharCode(65 + ((col - 1) % 26));
    return [{
      label,
      rows: `${header + 1}-${last}`,
      schema: { name: letters(name.from), desc: letters(desc.from), weight: letters(weight.from), qty: letters(qty.from) },
      items,
    }];
  });
}

function readInventory(main: Sheet, bag: Sheet | null) {
  const section = main.need(/^——负重/).row;
  const near = (l: Label) => l.row > section && l.row <= section + 6;
  const under = (text: string) => toNumber(main.below(main.find(text, near)));
  const coin = (text: string) => toNumber(main.right(main.find(text, near))) ?? 0;
  const totalRaw = main.below(main.find("总财富", near));

  const wondrous_items = [];
  const consumables = [];
  const wondrousTitle = main.find("奇物");
  const consumableTitle = main.find("消耗品", l => l.col === wondrousTitle?.col);
  if (wondrousTitle && consumableTitle) {
    const columns = headerColumns(main, wondrousTitle.row, wondrousTitle.col);
    for (let row = wondrousTitle.row + 1; row < consumableTitle.row; row++) {
      const name = cellIn(main, row, columns("奇物"));
      if (!name) continue;
      wondrous_items.push({
        name,
        attuned: isYes(cellIn(main, row, columns("同调"))),
        rarity: cellIn(main, row, columns("稀有度")),
        slot: cellIn(main, row, columns("部位")),
        description: cellIn(main, row, columns("特性")),
      });
    }
    const used = headerColumns(main, consumableTitle.row, consumableTitle.col);
    for (let row = consumableTitle.row + 1; row < section; row++) {
      const name = cellIn(main, row, used("消耗品"));
      if (!name) continue;
      consumables.push({
        name,
        rarity: cellIn(main, row, used("稀有度")),
        description: cellIn(main, row, used("描述")),
        quantity: toNumber(cellIn(main, row, used("数量"))),
      });
    }
  }

  return {
    currency: {
      wallet: { gp: coin("GP"), pp: coin("PP"), ep: coin("EP"), sp: coin("SP"), cp: coin("CP") },
      total_gp: totalRaw ? toNumber(totalRaw.replace(/\s*GP$/i, "")) : null,
      total_gp_raw: totalRaw,
    },
    encumbrance: {
      equipment_weight: under("装备"),
      pack1_weight: under("背包1"),
      pack2_weight: under("背包2"),
      total_weight: under("总负重"),
      light_threshold: under("轻载"),
      heavy_threshold: under("重载"),
      overloaded_threshold: under("超载"),
      max_capacity: under("最大载重"),
    },
    items: [],
    wondrous_items,
    consumables,
    containers: bag ? readContainers(bag) : [],
  };
}

const NUMERALS = "一二三四五六七八九";

function diceBot(
  abilities: ReturnType<typeof readAbilities>,
  core: ReturnType<typeof readCoreStats>,
  skills: ReturnType<typeof readSkills>,
): string {
  const parts: [string, number | null][] = [
    ...ABILITIES.map(([key, label]): [string, number | null] =>
      [label + (abilities[key].save.proficient ? "*" : ""), abilities[key].total]),
    ["hp", core.hp.current], ["hpmax", core.hp.max], ["先攻", core.initiative], ["ac", core.ac], ["dc", core.dc],
    ["pp", core.passive_perception], ["熟练", core.proficiency_bonus],
    ...skills.map((s): [string, number] =>
      [(s.name === "医药" ? "医疗" : s.name) + (s.proficiency === "none" ? "" : "*"), s.misc_bonus]),
  ];
  return ".st " + parts.filter(([, value]) => value !== null).map(([key, value]) => `${key}:${value}`).join(" ");
}

export async function parseXlsx(bytes: Uint8Array): Promise<object> {
  const read = openZip(bytes);
  const workbook = await read("xl/workbook.xml");
  const relations = await read("xl/_rels/workbook.xml.rels");
  if (!workbook || !relations) throw new Error(BAD_FILE);

  const targets = new Map<string, string>();
  for (const [tag] of relations.matchAll(/<Relationship\s[^>]*>/g)) {
    const id = /\bId="([^"]*)"/.exec(tag)?.[1], target = /\bTarget="([^"]*)"/.exec(tag)?.[1];
    if (id && target) targets.set(id, target.startsWith("/") ? target.slice(1) : `xl/${target}`);
  }
  const paths = new Map<string, string>();
  for (const [tag] of workbook.matchAll(/<sheet\s[^>]*>/g)) {
    const name = /\bname="([^"]*)"/.exec(tag)?.[1], id = /\br:id="([^"]*)"/.exec(tag)?.[1];
    const path = id && targets.get(id);
    if (name && path) paths.set(unescapeXml(name), path);
  }
  const mainPath = paths.get("主要");
  const backgroundPath = paths.get("背景") && !paths.has("起源") ? paths.get("背景") : paths.get("起源");
  if (!mainPath || !backgroundPath) throw new Error(BAD_TEMPLATE);

  const shared = sharedStrings((await read("xl/sharedStrings.xml")) ?? "");
  const load = async (path: string | undefined) => {
    const xml = path ? await read(path) : null;
    return xml === null ? null : new Sheet(xml, shared);
  };
  const main = await load(mainPath);
  const bg = await load(backgroundPath);
  const title = main && /DND\s*5E(?:2024)?\s*人物卡\s*(?:<(.*?)(ver\.)?>)?/i.exec(main.get(1, 1) ?? "");
  if (!main || !bg || !title) throw new Error(BAD_TEMPLATE);

  const classes = readClasses(main);
  const abilities = readAbilities(main);
  const skills = readSkills(main);
  const core = readCoreStats(main);
  const spellcasting = await readSpellcasting(main, core.dc_ability, () => load(paths.get("法术大全")));
  const versions = main.labels().filter(l => l.text === "版本" && l.row < 4);
  const ruleset = main.right(versions[0]);
  const layout = main.right(versions[1]);

  return {
    schema_version: "0.3",
    meta: {
      template_name: title[1]?.trim() || null,
      template_version: title[2] ?? null,
      layout_version: layout ? `v${layout.replace(/^v/i, "")}` : null,
      ruleset,
      source_file: null,
      parsed_at: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    },
    identity: readIdentity(main, bg),
    classes,
    total_level: classes.reduce((sum, c) => sum + (c.level ?? 0), 0),
    abilities,
    core_stats: core,
    defenses: readDefenses(main),
    skills,
    combat: readCombat(main),
    spellcasting,
    features: readFeatures(main),
    special_resources: readSpecialResources(main),
    background: readBackground(bg),
    inventory: readInventory(main, await load(paths.get("背包"))),
    auto_resources: Object.entries(spellcasting.spell_slots).map(([level, slot]) => ({
      id: `auto-spell-slot-${level}`,
      name: `${NUMERALS[Number(level) - 1]}环法术位`,
      type: "count",
      current: slot.current ?? slot.max,
      max: slot.max,
      icon: "spellbook",
    })),
    exports: { dice_bot: diceBot(abilities, core, skills), embedded_json: null },
  };
}
