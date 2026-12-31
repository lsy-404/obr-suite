import { Hono, type Context } from 'hono';
import { accounts, currentUser, guestsAllowed, passwordMode, session, ssoClaim, ssoFinish, ssoReady, ssoStart, userOf, type App } from './auth';
import type { Env, User } from './env';
import type { CardRow, LogEntry } from './room';
import { parseXlsx } from './xlsx';

export { Accounts } from './accounts';
export { Room } from './room';

const MAX_CARD = 5_000_000, MAX_XLSX = 20_000_000, MAX_DOCUMENT = 1_500_000, MAX_LOG_BODY = 1_000_000, MAX_FILE = 20_000_000;
const CARD_ID = /^[A-Za-z0-9_-]{1,100}$/;
const CHM = 'https://5echm.kagangtuya.top/';
const DEFAULT_UPSTREAM = 'https://obr.dnd.center';

type Ctx = Context<App>;
type Json = Record<string, unknown>;

const pages = (caches as unknown as { default: Cache }).default;
const app = new Hono<App>();
const ip = (c: Ctx) => c.req.header('cf-connecting-ip') ?? 'local';
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (b: Uint8Array) => new TextDecoder().decode(b);
const utf8 = (s: string) => new TextEncoder().encode(s);

function roomStub(env: Env, id: string) {
  const name = id.replace(/[^a-zA-Z0-9-]/g, '').slice(0, 64);
  return name ? env.ROOM.get(env.ROOM.idFromName(name)) : null;
}

async function readBody(body: ReadableStream | null, limit: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!body) return new Uint8Array();
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > limit) return null;
    parts.push(chunk);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out;
}

async function readJson(c: Ctx, limit: number): Promise<unknown> {
  const data = await readBody(c.req.raw.body, limit);
  if (!data) return undefined;
  try { return JSON.parse(text(data)); } catch { return undefined; }
}

app.onError((e, c) => { console.error(e); return c.json({ error: '服务出错，请重试' }, 500); });

app.get('/api/chm', async c => {
  const path = c.req.query('path') ?? '';
  if (!/^topics\/[^?#\\]+\.html?$/i.test(path) || path.split('/').includes('..')) return c.json({ error: '页面地址无效' }, 400);
  if (!await accounts(c.env).allow(`chm:${ip(c)}`, 60)) return c.json({ error: '请求太频繁，请稍后再试' }, 429);
  const url = CHM + path.split('/').map(encodeURIComponent).join('/');
  const cached = await pages.match(url);
  if (cached) return new Response(cached.body, cached);
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (!res?.ok) return c.json({ error: '不全书没有返回这个页面' }, 502);
  const data = await readBody(res.body as ReadableStream | null, 3_000_000);
  if (!data) return c.json({ error: '页面过大' }, 502);
  // sandbox 使第三方页面即使被直接打开也不在本站来源下执行
  const out = new Response(data, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': 'sandbox', 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff' } });
  c.executionCtx.waitUntil(pages.put(url, out.clone()));
  return out;
});

app.get('/api/auth/config', c => {
  const mode = passwordMode(c.env), sso = ssoReady(c.env) ? { name: c.env.OIDC_NAME || 'SSO' } : null;
  if (mode === 'off' && !sso) return c.json({ error: '没有启用任何登录方式' }, 500);
  c.header('cache-control', 'max-age=60');
  return c.json({ password: mode === 'off' ? null : { register: mode === 'open' }, sso, guests: guestsAllowed(c.env) });
});

async function credentials(c: Ctx, create: boolean) {
  const mode = passwordMode(c.env);
  if (mode === 'off') return c.json({ error: '密码登录未启用' }, 403);
  if (create && mode !== 'open') return c.json({ error: '注册已关闭' }, 403);
  const body = await readJson(c, 4096);
  const name = isObject(body) && typeof body.name === 'string' ? body.name.trim() : '';
  const password = isObject(body) && typeof body.password === 'string' ? body.password : '';
  if (!name || name.length > 24) return c.json({ error: '名字需要 1 到 24 个字' }, 400);
  if (password.length < 6 || password.length > 200) return c.json({ error: '密码需要 6 到 200 位' }, 400);
  if (!await accounts(c.env).allow(`login:${ip(c)}`, 15)) return c.json({ error: '尝试太频繁，请一分钟后再试' }, 429);
  const r = create ? await accounts(c.env).register(name, password) : await accounts(c.env).login(name, password);
  if ('error' in r) {
    if (r.error === 'taken') return c.json({ error: '这个名字已被使用' }, 409);
    if (r.error === 'locked') return c.json({ error: '密码错误次数过多，请 10 分钟后再试' }, 429);
    return c.json({ error: '名字或密码不对' }, 401);
  }
  return c.json(await session(c.env, r.user));
}
app.post('/api/auth/register', c => credentials(c, true));
app.post('/api/auth/login', c => credentials(c, false));
app.get('/api/auth/sso', ssoStart);
app.get('/api/auth/callback', ssoFinish);
app.post('/api/auth/sso/claim', async c => {
  const body = await readJson(c, 1024);
  const verifier = isObject(body) && typeof body.verifier === 'string' ? body.verifier : '';
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return c.json({ error: '登录凭据无效' }, 400);
  if (!await accounts(c.env).allow(`claim:${ip(c)}`, 120)) return c.json({ error: '请求太频繁，请稍后再试' }, 429);
  return ssoClaim(c, verifier);
});
app.get('/api/auth/me', async c => {
  const user = await currentUser(c);
  return user ? c.json({ user }) : c.json({ error: '请先登录' }, 401);
});

const sha256Hex = async (text: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, '0')).join('');
const tableName = (body: unknown) => isObject(body) && typeof body.name === 'string' ? body.name.trim().slice(0, 60) : '';
app.get('/api/tables', async c => {
  const user = await currentUser(c);
  return user ? c.json({ tables: await accounts(c.env).tables(user.uid) }) : c.json({ error: '请先登录' }, 401);
});
app.post('/api/tables', async c => {
  const user = await currentUser(c);
  if (!user) return c.json({ error: '请先登录' }, 401);
  if (!await accounts(c.env).allow(`create:${user.uid}`, 10)) return c.json({ error: '请求太频繁，请稍后再试' }, 429);
  const name = tableName(await readJson(c, 1024)) || `${user.name}的房间`;
  const room = crypto.randomUUID().replaceAll('-', '').slice(0, 20);
  await roomStub(c.env, room)!.create(user.uid, name);
  await accounts(c.env).visit(user.uid, room, name, true);
  return c.json({ room });
});
app.patch('/api/tables/:room', async c => {
  const user = await currentUser(c), room = c.req.param('room'), name = tableName(await readJson(c, 1024));
  if (!user) return c.json({ error: '请先登录' }, 401);
  if (!name) return c.json({ error: '请填写房间名' }, 400);
  if (!await roomStub(c.env, room)?.rename(user.uid, name)) return c.json({ error: '只有房主能改名' }, 403);
  await accounts(c.env).visit(user.uid, room, name, true);
  return c.json({ ok: true });
});
/** 房主删除整个房间，其他人只从自己的列表移除。 */
app.delete('/api/tables/:room', async c => {
  const user = await currentUser(c), room = c.req.param('room');
  if (!user) return c.json({ error: '请先登录' }, 401);
  await roomStub(c.env, room)?.destroy(user.uid);
  await accounts(c.env).forget(user.uid, room);
  return c.json({ ok: true });
});
app.get('/api/rooms/:room/socket', async c => {
  if (c.req.header('upgrade') !== 'websocket') return c.json({ error: '需要 WebSocket' }, 426);
  if (c.req.header('origin') !== new URL(c.req.url).origin) return c.json({ error: '来源不正确' }, 403);
  const [, token = '', guest = ''] = (c.req.header('sec-websocket-protocol') ?? '').split(',').map(x => x.trim());
  let user = await userOf(c.env, token);
  if (!user) {
    const name = (c.req.query('name') ?? '').trim().slice(0, 24);
    if (!guestsAllowed(c.env) || !/^[a-f0-9]{32}$/.test(guest) || !name) return c.json({ error: '请先登录' }, 401);
    // 玩家编号对全桌可见，访客口令只以摘要形式出现
    user = { uid: `guest-${(await sha256Hex(guest)).slice(0, 32)}`, name };
  }
  const stub = roomStub(c.env, c.req.param('room')), connection = c.req.query('connection') ?? '';
  if (!stub || !/^[a-f0-9-]{36}$/.test(connection)) return c.json({ error: '房间号无效' }, 400);
  const res = await stub.fetch('https://room/', { headers: { upgrade: 'websocket', 'x-uid': user.uid, 'x-name': encodeURIComponent(user.name), 'x-connection': connection } });
  if (res.status === 101 && !user.uid.startsWith('guest-')) c.executionCtx.waitUntil(accounts(c.env).visit(user.uid, c.req.param('room'), decodeURIComponent(res.headers.get('x-table-name')!), res.headers.get('x-table-owner') === '1'));
  return res;
});

/** 房间内的受保护操作：要求持有房间密钥，未开放访客时还要求登录。 */
async function member(c: Ctx, roomId: string) {
  const user: User | null = await currentUser(c);
  if (!user && !guestsAllowed(c.env)) return c.json({ error: '请先登录' }, 401);
  const stub = roomStub(c.env, roomId);
  if (!stub) return c.json({ error: '房间号无效' }, 400);
  const access = await stub.access(user?.uid ?? '', c.req.header('x-room-key') ?? '');
  return access ? { stub, owner: access.owner } : c.json({ error: '房间密钥不正确，请重新进入房间' }, 403);
}

const IMAGES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'];
app.get('/api/rooms/:room/files', async c => {
  const m = await member(c, c.req.param('room'));
  return m instanceof Response ? m : c.json({ files: await m.stub.listFiles() });
});
app.post('/api/rooms/:room/files', async c => {
  const m = await member(c, c.req.param('room'));
  if (m instanceof Response) return m;
  const mime = c.req.header('content-type') ?? '', width = Number(c.req.query('width')), height = Number(c.req.query('height'));
  if (!IMAGES.includes(mime) || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return c.json({ error: '只支持 PNG、JPEG、WebP、GIF 和 AVIF 图片' }, 400);
  const data = await readBody(c.req.raw.body, MAX_FILE);
  if (!data?.length) return c.json({ error: '图片超过 20 MB' }, 413);
  const file = { id: newCardId() + newCardId(), name: (c.req.query('name') ?? '').slice(0, 100), type: (c.req.query('type') ?? 'CHARACTER').slice(0, 20), mime, width, height, size: data.length };
  return await m.stub.writeFile(file, data) ? c.json(file) : c.json({ error: '这个房间的图片已超过 500 MB' }, 413);
});
app.delete('/api/rooms/:room/files/:file', async c => {
  const m = await member(c, c.req.param('room'));
  if (m instanceof Response) return m;
  await m.stub.deleteFile(c.req.param('file'));
  return c.json({ ok: true });
});
app.get('/files/:room/:file', async c => {
  const cached = await pages.match(c.req.url);
  if (cached) return new Response(cached.body, cached);
  const file = await roomStub(c.env, c.req.param('room'))?.readFile(c.req.param('file'));
  if (!file) return c.json({ error: '没有这张图片' }, 404);
  const out = new Response(file.data as Uint8Array<ArrayBuffer>, { headers: { 'content-type': file.mime, 'cache-control': 'public, max-age=31536000, immutable', 'access-control-allow-origin': '*', 'content-security-policy': 'sandbox', 'x-content-type-options': 'nosniff' } });
  c.executionCtx.waitUntil(pages.put(c.req.url, out.clone()));
  return out;
});

const documentKey = /^[a-zA-Z0-9_-]{1,160}$/;
app.get('/api/rooms/:room/documents/:key', async c => {
  const m = await member(c, c.req.param('room'));
  if (m instanceof Response) return m;
  if (!documentKey.test(c.req.param('key'))) return c.json({ error: '无效的共享文档' }, 400);
  const doc = await m.stub.readDocument(c.req.param('key'));
  return c.body(`{"revision":${doc.revision},"data":${doc.data}}`, 200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
});
app.put('/api/rooms/:room/documents/:key', async c => {
  const m = await member(c, c.req.param('room'));
  if (m instanceof Response) return m;
  if (!documentKey.test(c.req.param('key'))) return c.json({ error: '无效的共享文档' }, 400);
  const body = await readJson(c, MAX_DOCUMENT);
  if (!isObject(body) || !Number.isSafeInteger(body.expected) || (body.expected as number) < 0 || !isObject(body.data)) return c.json({ error: '无效的共享配置' }, 400);
  const revision = await m.stub.writeDocument(c.req.param('key'), body.expected as number, JSON.stringify(body.data));
  return revision === null ? c.json({ error: '共享配置已被其他客户端修改，请重试' }, 409) : c.json({ revision, data: body.data });
});

app.get('/api/rooms/:room/log', async c => {
  const m = await member(c, c.req.param('room'));
  if (m instanceof Response) return m;
  const before = Number(c.req.query('before')) || Number.MAX_SAFE_INTEGER;
  const limit = Math.min(Math.max(Math.trunc(Number(c.req.query('limit')) || 100), 1), 200);
  const entries = await m.stub.readLog(m.owner, before, limit);
  return c.body(`{"entries":[${entries.join(',')}]}`, 200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
});
app.post('/api/rooms/:room/log', async c => {
  const m = await member(c, c.req.param('room'));
  if (m instanceof Response) return m;
  const body = await readJson(c, MAX_LOG_BODY);
  if (!isObject(body) || !Array.isArray(body.entries) || body.entries.length > 200) return c.json({ error: '日志需要是不超过 200 条的列表' }, 400);
  const entries = [];
  for (const e of body.entries as LogEntry[]) {
    if (!isObject(e) || typeof e.id !== 'string' || !e.id || e.id.length > 100 || !Number.isFinite(e.ts) || typeof e.gm !== 'boolean') return c.json({ error: '日志条目无效' }, 400);
    const json = JSON.stringify(e);
    if (utf8(json).length > 4096) return c.json({ error: '单条日志超过 4 KB' }, 413);
    entries.push({ id: e.id, ts: e.ts, gm: e.gm, json });
  }
  await m.stub.appendLog(entries);
  return c.json({ ok: true });
});

const cardName = (data: Json) => {
  const identity = isObject(data.identity) ? data.identity : {};
  const name = [identity.character_name, identity.display_name].find((x): x is string => typeof x === 'string' && !!x.trim());
  return name?.trim().slice(0, 100) ?? '';
};
const entry = (c: Ctx, room: string, row: CardRow) => c.json({
  id: row.id, name: row.name, uploader: row.uploader, uploaded_at: row.uploaded_at,
  url: `${new URL(c.req.url).origin}/characters/${encodeURIComponent(room)}/${row.id}/index.html`,
});
const uploader = (c: Ctx) => c.req.query('uploader')?.slice(0, 80);
const newCardId = () => crypto.randomUUID().replaceAll('-', '').slice(0, 16);

async function fetchUpstream(c: Ctx, path: string): Promise<{ data: Uint8Array; json: Json } | null> {
  const setting = c.env.UPSTREAM_ORIGIN ?? DEFAULT_UPSTREAM;
  if (!setting) return null;
  const origin = new URL(setting).origin;
  if (origin === new URL(c.req.url).origin) return null;
  if (!await accounts(c.env).allow(`upstream:${ip(c)}`, 120)) return null;
  const signal = AbortSignal.timeout(10_000);
  try {
    let url = new URL(path, origin);
    for (let hop = 0; hop < 4; hop++) {
      const res = await fetch(url, { redirect: 'manual', signal });
      if (res.status >= 300 && res.status < 400) {
        url = new URL(res.headers.get('location') ?? '', url);
        if (url.origin !== origin) return null;
        continue;
      }
      if (!res.ok) return null;
      const data = await readBody(res.body as ReadableStream | null, MAX_CARD);
      const json: unknown = data && JSON.parse(text(data));
      return data && isObject(json) && json.schema_version === '0.3' ? { data, json } : null;
    }
  } catch (e) {
    console.warn('upstream', e instanceof Error ? e.message : e);
  }
  return null;
}

app.get('/characters/:room/:card/data.json', async c => {
  const { room, card } = c.req.param();
  c.header('access-control-allow-origin', '*');
  c.header('cache-control', 'no-store');
  const stub = roomStub(c.env, room);
  if (!stub || !CARD_ID.test(card)) return c.json({ error: '角色卡地址无效' }, 400);
  let found = await stub.readCard(card);
  if (found.state === 'missing') {
    const upstream = await fetchUpstream(c, `/characters/${encodeURIComponent(room)}/${card}/data.json`);
    if (upstream) {
      await stub.importCard(card, upstream.data, cardName(upstream.json));
      found = await stub.readCard(card);
    }
  }
  return found.state === 'ok'
    ? c.body(found.data as Uint8Array<ArrayBuffer>, 200, { 'content-type': 'application/json; charset=utf-8' })
    : c.json({ error: '没有这张角色卡' }, 404);
});

function viewer(c: Ctx) {
  const url = new URL(c.req.url);
  const room = c.req.param('room')!, card = c.req.param('card')!;
  const params = new URLSearchParams({ legacyViewer: '1', intro: '0', lang: c.req.query('lang') === 'en' ? 'en' : 'zh', data_url: `${url.origin}/characters/${encodeURIComponent(room)}/${encodeURIComponent(card)}/data.json` });
  return c.redirect(`/suite/card-viewer/?${params}`);
}
app.get('/characters/:room/:card', viewer);
app.get('/characters/:room/:card/', viewer);
app.get('/characters/:room/:card/index.html', viewer);

app.post('/api/character/create-from-json', async c => {
  const room = c.req.query('room') ?? '';
  const m = await member(c, room);
  if (m instanceof Response) return m;
  const body = await readJson(c, MAX_CARD);
  if (!isObject(body) || !isObject(body.data)) return c.json({ error: '角色卡不是有效的 JSON，或超过 5 MB' }, 400);
  const row = await m.stub.writeCard(newCardId(), utf8(JSON.stringify(body.data)), cardName(body.data) || '未命名角色', uploader(c) ?? '');
  return entry(c, room, row!);
});

async function readSheet(c: Ctx): Promise<{ data: Uint8Array; name: string; file: string } | Response> {
  const body = await readBody(c.req.raw.body, MAX_XLSX);
  if (!body) return c.json({ error: '文件超过 20 MB' }, 413);
  const form = await new Response(body, { headers: { 'content-type': c.req.header('content-type') ?? '' } }).formData().catch(() => null);
  const file = form?.get('file') as unknown as File | string | null | undefined;
  if (!file || typeof file === 'string') return c.json({ error: '请选择 XLSX 文件' }, 400);
  let parsed: object;
  try {
    parsed = await parseXlsx(new Uint8Array(await file.arrayBuffer()));
  } catch (e) {
    return c.json({ error: `无法解析这张角色卡：${e instanceof Error ? e.message : e}` }, 400);
  }
  const data = utf8(JSON.stringify(parsed));
  if (data.length > MAX_CARD) return c.json({ error: '角色卡数据超过 5 MB' }, 413);
  return { data, name: cardName(parsed as Json), file: file.name.replace(/\.xlsx$/i, '').slice(0, 100) };
}

app.post('/api/character/upload', async c => {
  const room = c.req.query('room') ?? '';
  const m = await member(c, room);
  if (m instanceof Response) return m;
  const sheet = await readSheet(c);
  if (sheet instanceof Response) return sheet;
  const row = await m.stub.writeCard(newCardId(), sheet.data, sheet.name || sheet.file, uploader(c) ?? '');
  return entry(c, room, row!);
});

app.post('/api/character/refresh', async c => {
  const room = c.req.query('room') ?? '', card = c.req.query('card') ?? '';
  const m = await member(c, room);
  if (m instanceof Response) return m;
  if (!CARD_ID.test(card)) return c.json({ error: '角色卡地址无效' }, 400);
  const sheet = await readSheet(c);
  if (sheet instanceof Response) return sheet;
  const row = await m.stub.writeCard(card, sheet.data, sheet.name);
  return row ? entry(c, room, row) : c.json({ error: '这张角色卡已删除' }, 404);
});

app.put('/api/character/:room/:card/data', async c => {
  const { room, card } = c.req.param();
  const m = await member(c, room);
  if (m instanceof Response) return m;
  if (!CARD_ID.test(card)) return c.json({ error: '角色卡地址无效' }, 400);
  const body = await readJson(c, MAX_CARD);
  if (!isObject(body)) return c.json({ error: '角色卡不是有效的 JSON，或超过 5 MB' }, 400);
  const row = await m.stub.writeCard(card, utf8(JSON.stringify(body)), cardName(body));
  return row ? entry(c, room, row) : c.json({ error: '这张角色卡已删除' }, 404);
});

app.post('/api/character/:room/:card/copy', async c => {
  const { room, card } = c.req.param(), from = c.req.query('from') ?? '';
  const m = await member(c, room);
  if (m instanceof Response) return m;
  const source = roomStub(c.env, from);
  if (!source || !CARD_ID.test(card)) return c.json({ error: '角色卡地址无效' }, 400);
  const local = await source.readCard(card);
  const data = local.state === 'ok' ? local.data
    : local.state === 'missing' ? (await fetchUpstream(c, `/characters/${encodeURIComponent(from)}/${card}/data.json`))?.data : undefined;
  if (!data) return c.json({ error: '没有这张角色卡' }, 404);
  await m.stub.importCard(card, data, cardName(JSON.parse(text(data)) as Json));
  return c.json({ ok: true });
});

app.delete('/api/character/:room/:card', async c => {
  const { room, card } = c.req.param();
  const m = await member(c, room);
  if (m instanceof Response) return m;
  if (!CARD_ID.test(card)) return c.json({ error: '角色卡地址无效' }, 400);
  await m.stub.deleteCard(card);
  return c.json({ ok: true });
});

app.all('/api/*', c => c.json({ error: '没有这个接口' }, 404));

export default app;
