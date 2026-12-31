import { readFileSync, writeFileSync } from 'node:fs';
import { glyphNames } from '../src/modules/battle/glyph-map.ts';

const root = new URL('..', import.meta.url);
const { icons, aliases = {} } = JSON.parse(readFileSync(new URL('node_modules/@iconify-json/game-icons/icons.json', root), 'utf8'));
const names = glyphNames(), missing = names.filter(n => !(icons[n] ?? icons[aliases[n]?.parent]));
if (missing.length) throw new Error(`game-icons 没有：${missing.join(' ')}`);
writeFileSync(new URL('src/modules/battle/glyphs.json', root), JSON.stringify(Object.fromEntries(names.map(n => [n, (icons[n] ?? icons[aliases[n].parent]).body]))));
console.log(names.length);
