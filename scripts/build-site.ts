import { execFileSync } from 'node:child_process';
import { cpSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..'), dist = join(root, 'dist'), site = join(root, 'site');
const run = (...args: string[]) => execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit', env: { ...process.env, SUITE_BASE: 'suite' } });

run(join(root, 'node_modules/vite/bin/vite.js'), 'build');
if (process.env.DND_CARD_WEB_ROOT) run(join(root, 'tools/build-legacy-card-viewer.mjs'));

rmSync(site, { recursive: true, force: true });
cpSync(dist, join(site, 'suite'), { recursive: true });
// Its offline shell would answer navigations with a redirected copy, which browsers reject
rmSync(join(site, 'suite/card-viewer/sw.js'), { force: true });
renameSync(join(site, 'suite/table.html'), join(site, 'index.html'));
writeFileSync(join(site, '_headers'), "/*\n  Content-Security-Policy: frame-ancestors 'self'\n");
