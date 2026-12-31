import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import * as oidc from 'openid-client';
import type { Env, User } from './env';

export type App = { Bindings: Env; Variables: { user: User } };
type Ctx = Context<App>;

const LOGIN = 'suite_login';
const SESSION_MS = 90 * 86_400_000, LOGIN_MS = 10 * 60_000;
export const accounts = (env: Env) => env.ACCOUNTS.get(env.ACCOUNTS.idFromName('accounts'));

let hmac: Promise<CryptoKey> | null = null;
function key(env: Env): Promise<CryptoKey> {
  if (!hmac) {
    hmac = accounts(env).sessionKey().then(k => crypto.subtle.importKey('raw', new TextEncoder().encode(k), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']));
    hmac.catch(() => { hmac = null; });
  }
  return hmac;
}
const enc = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const dec = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), x => x.charCodeAt(0));

async function seal(env: Env, kind: string, value: object, exp: number): Promise<string> {
  const payload = enc(new TextEncoder().encode(JSON.stringify({ ...value, kind, exp })));
  return `${payload}.${enc(new Uint8Array(await crypto.subtle.sign('HMAC', await key(env), new TextEncoder().encode(payload))))}`;
}
async function open<T>(env: Env, kind: string, sealed: string | undefined): Promise<T | null> {
  const [payload, mac] = sealed?.split('.') ?? [];
  if (!payload || !mac) return null;
  try {
    if (!await crypto.subtle.verify('HMAC', await key(env), dec(mac), new TextEncoder().encode(payload))) return null;
    const v = JSON.parse(new TextDecoder().decode(dec(payload))) as T & { kind: string; exp: number };
    return v.kind === kind && v.exp > Date.now() ? v : null;
  } catch { return null; }
}

export async function session(env: Env, user: User) {
  const exp = Date.now() + SESSION_MS;
  return { token: await seal(env, 'session', { uid: user.uid, name: user.name }, exp), exp, user: { uid: user.uid, name: user.name } };
}
export async function currentUser(c: Ctx): Promise<User | null> {
  return userOf(c.env, /^Bearer (\S+)$/.exec(c.req.header('authorization') ?? '')?.[1]);
}
export async function userOf(env: Env, token?: string): Promise<User | null> {
  const s = await open<User>(env, 'session', token);
  return s && { uid: s.uid, name: s.name };
}

// Overture 会把隐藏输入的占位符原样写入变量，因此要求 issuer 是有效地址
export const ssoReady = (env: Env) => URL.canParse(env.OIDC_ISSUER ?? '') && !!env.OIDC_CLIENT_ID;
export const passwordMode = (env: Env) => env.PASSWORD_LOGIN || 'open';
export const guestsAllowed = (env: Env) => env.ALLOW_GUESTS === 'true';
let discovered: Promise<oidc.Configuration> | null = null;
function discover(env: Env) {
  if (!discovered) {
    const issuer = new URL(env.OIDC_ISSUER!), secret = env.OIDC_CLIENT_SECRET;
    const local = issuer.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(issuer.hostname);
    discovered = oidc.discovery(issuer, env.OIDC_CLIENT_ID!, undefined, secret ? oidc.ClientSecretBasic(secret) : oidc.None(), local ? { execute: [oidc.allowInsecureRequests] } : undefined);
    discovered.catch(() => { discovered = null; });
  }
  return discovered;
}

interface LoginState { verifier: string; state: string; nonce: string; ticket: string }
const callback = (c: Ctx) => `${new URL(c.req.url).origin}/api/auth/callback`;
const secure = (c: Ctx) => new URL(c.req.url).protocol === 'https:';

function page(c: Ctx, message: string, status: 200 | 400 | 403 | 404 = 200) {
  return c.html(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>登录</title><body style="background:#16213e;color:#e6e8ee;font:16px system-ui;text-align:center;padding-top:30vh">${message}`, status);
}

export async function ssoStart(c: Ctx) {
  if (!ssoReady(c.env)) return page(c, 'SSO 尚未配置', 404);
  // 只接受本站脚本发起的跳转，防止用他人生成的链接骗取会话
  const site = c.req.header('sec-fetch-site');
  if (site && site !== 'same-origin') return page(c, '请从网站内打开登录窗口', 403);
  const ticket = c.req.query('ticket') ?? '';
  if (!/^[A-Za-z0-9_-]{43}$/.test(ticket)) return page(c, '登录链接无效', 400);
  const config = await discover(c.env);
  const s: LoginState = { verifier: oidc.randomPKCECodeVerifier(), state: oidc.randomState(), nonce: oidc.randomNonce(), ticket };
  setCookie(c, LOGIN, await seal(c.env, 'login', s, Date.now() + LOGIN_MS), { httpOnly: true, sameSite: 'Lax', path: '/api/auth', secure: secure(c), maxAge: LOGIN_MS / 1000 });
  return c.redirect(oidc.buildAuthorizationUrl(config, {
    redirect_uri: callback(c), scope: 'openid profile', state: s.state, nonce: s.nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(s.verifier), code_challenge_method: 'S256',
  }).href);
}

export async function ssoFinish(c: Ctx) {
  const s = await open<LoginState>(c.env, 'login', getCookie(c, LOGIN));
  setCookie(c, LOGIN, '', { path: '/api/auth', maxAge: 0 });
  if (!s) return page(c, '登录已过期，请重试', 400);
  try {
    const tokens = await oidc.authorizationCodeGrant(await discover(c.env), new URL(c.req.url), { pkceCodeVerifier: s.verifier, expectedState: s.state, expectedNonce: s.nonce, idTokenExpected: true });
    const claims = tokens.claims()!;
    const name = [claims.nickname, claims.name, claims.preferred_username].find((x): x is string => typeof x === 'string' && !!x) ?? '';
    const user = await accounts(c.env).external(`${claims.iss}#${claims.sub}`, name);
    await accounts(c.env).putTicket(s.ticket, user, LOGIN_MS);
    return page(c, '可以关闭此窗口');
  } catch (e) {
    console.error('sso', e instanceof Error ? e.message : e);
    return page(c, 'SSO 登录失败', 400);
  }
}

export async function ssoClaim(c: Ctx, verifier: string) {
  const ticket = enc(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const user = await accounts(c.env).takeTicket(ticket);
  return user ? c.json(await session(c.env, user)) : c.json({ pending: true }, 202);
}
