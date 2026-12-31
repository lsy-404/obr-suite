import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';

const root = resolve(import.meta.dirname, '..'), out = join(root, 'dist-overture'), stage = mkdtempSync(join(tmpdir(), 'overture-'));
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const l = (zh: string, en: string) => ({ 'zh-CN': zh, en });
const run = (...args: string[]) => execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit' });

run(join(root, 'scripts/build-site.ts'));
const bundle = join(stage, 'bundle');
run(join(root, 'node_modules/wrangler/bin/wrangler.js'), 'deploy', '--dry-run', '--outdir', bundle);
// wrangler.jsonc 不含注释，可直接按 JSON 读取
const config = json(join(root, 'wrangler.jsonc'));

mkdirSync(join(stage, 'worker'));
cpSync(join(bundle, 'index.js'), join(stage, 'worker/index.js'));
rmSync(bundle, { recursive: true });
cpSync(join(root, 'overture/recipe.js'), join(stage, 'recipe.js'));
const assetsDir = join(stage, 'assets');
cpSync(join(root, 'site'), assetsDir, { recursive: true });
const assets = readdirSync(assetsDir, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => join(f.parentPath, f.name)).filter(f => f !== join(assetsDir, '_headers')).sort();
writeFileSync(join(stage, 'assets-manifest.json'), JSON.stringify(Object.fromEntries(assets.map(path => {
  const bytes = readFileSync(path);
  // 内容类型由扩展名决定，摘要需包含扩展名
  return [`/${relative(assetsDir, path).split(sep).join('/')}`, { hash: createHash('sha256').update(bytes).update(path.slice(path.lastIndexOf('.'))).digest('hex').slice(0, 32), size: bytes.length }];
}))));

rmSync(out, { recursive: true, force: true });
mkdirSync(out);
execFileSync('tar', ['czf', join(out, 'overture.tar.gz'), '-C', stage, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
rmSync(stage, { recursive: true });
const archive = readFileSync(join(out, 'overture.tar.gz')), sha256 = createHash('sha256').update(archive).digest('hex');

const withSso = { input: 'sso', equals: true }, unlessKept = { input: 'keep_login', equals: false, mode: 'overwrite' };
const tag = process.env.RELEASE_TAG || `v${json(join(root, 'package.json')).version}`;
const repo = `https://github.com/${process.env.GITHUB_REPOSITORY || 'FullPeople/obr-suite'}`;
writeFileSync(join(out, 'overture.json'), JSON.stringify({
  schema: 2, id: 'obr-suite', name: '全能套装',
  summary: l('运行在 Cloudflare Workers 上的 Owlbear Rodeo 跑团扩展', 'An Owlbear Rodeo TRPG extension on Cloudflare Workers'),
  homepage: repo, issues: { url: `${repo}/issues/new` },
  version: tag.replace(/^v/, ''), tag, buildTime: process.env.BUILD_TIME || new Date().toISOString(),
  package: { artifact: 'overture.tar.gz', sha256, bytes: archive.length },
  license: { id: 'GPL-3.0-only', text: readFileSync(join(root, 'LICENSE'), 'utf8') },
  authModes: ['oauth', 'auto'],
  permissions: [
    { key: 'scripts', requirement: 'required', oauthScopes: ['workers-scripts.write', 'workers-scripts.bind', 'workers-scripts.read'], scope: 'account', level: 'write', label: 'Workers Scripts', scenario: l('上传并启用 Worker、静态资源与 Durable Objects', 'Upload and activate the Worker, its assets and Durable Objects') },
    { key: 'domains', requirement: 'optional', oauthScopes: ['workers-routes.read', 'workers-routes.write', 'zone.read'], scope: 'account', level: 'write', label: 'Workers Routes', scenario: l('填写域名时绑定域名', 'Attach a domain when you enter one') },
  ],
  resources: [],
  worker: {
    defaultName: config.name, module: 'worker/index.js', assetsManifest: 'assets-manifest.json', assetsDir: 'assets', assetHeaders: 'assets/_headers', assetsBinding: config.assets.binding,
    compatibilityDate: config.compatibility_date,
    durableObjects: config.durable_objects.bindings.map((b: { name: string; class_name: string }) => ({ binding: b.name, className: b.class_name, storage: 'sqlite' })),
    assetsRouting: { runWorkerFirst: config.assets.run_worker_first },
    vars: [['PASSWORD_LOGIN', 'password_login'], ['ALLOW_GUESTS', 'guests'], ['OIDC_ISSUER', 'oidc_issuer'], ['OIDC_CLIENT_ID', 'oidc_client_id'], ['OIDC_NAME', 'oidc_name']].map(([name, id]) => ({ name, value: `\${input:${id}}` })),
  },
  inputs: [
    { id: 'domain', kind: 'domain', label: l('域名', 'Domain'), help: l('留空则使用 workers.dev 域名', 'Leave empty to use the workers.dev hostname') },
    { id: 'keep_login', kind: 'toggle', onlyMode: 'overwrite', default: true, label: l('保留现有登录设置', 'Keep the current sign-in settings') },
    { id: 'password_login', kind: 'select', default: 'open', visibleWhen: unlessKept, label: l('密码登录', 'Password sign-in'), help: l('关闭注册前先注册好账户；停用时需要启用 SSO', 'Register your accounts before closing registration; turning this off needs SSO'), options: [
      { value: 'open', label: l('启用，开放注册', 'On, anyone can register') }, { value: 'closed', label: l('启用，关闭注册', 'On, registration closed') }, { value: 'off', label: l('停用', 'Off') },
    ] },
    { id: 'sso', kind: 'toggle', visibleWhen: unlessKept, label: l('SSO 登录', 'SSO sign-in') },
    { id: 'oidc_issuer', kind: 'text', label: 'OIDC issuer', placeholder: 'https://id.example.com', visibleWhen: withSso, required: true },
    { id: 'oidc_client_id', kind: 'text', label: 'OIDC client ID', visibleWhen: withSso, required: true },
    { id: 'oidc_client_secret', kind: 'password', label: 'OIDC client secret', visibleWhen: withSso, help: l('公共客户端留空', 'Leave empty for a public client') },
    { id: 'oidc_name', kind: 'text', label: l('SSO 按钮名称', 'SSO button label'), visibleWhen: withSso },
    { id: 'guests', kind: 'toggle', visibleWhen: unlessKept, label: l('允许访客', 'Allow guests'), help: l('房间内的玩家不登录也能使用背包和日志；认领房间仍需登录', 'Players in a room can use bags and the log without signing in; claiming a room still needs an account') },
  ],
  capabilities: ['worker', 'assets', 'secrets', 'domains'],
  steps: [{ id: 'assets', label: l('上传静态资源', 'Upload assets') }, { id: 'worker', label: l('部署 Worker', 'Deploy the Worker'), weight: 2 }, { id: 'domain', label: l('绑定域名', 'Attach the domain'), optional: true }],
  health: { path: '/api/auth/config' },
  done: { links: [{ label: l('打开安装页', 'Open the install page'), href: '${url}' }] },
}, null, 2));
writeFileSync(join(out, 'overture.tar.gz.sha256'), `${sha256}  overture.tar.gz\n`);
console.log(`${tag}  ${(archive.length / 1e6).toFixed(2)} MB  ${sha256}`);
