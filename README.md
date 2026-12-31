# Full Suite 开发版

角色卡与 Wiki、总览、资源与公共仓库、投骰、音乐及三龙牌的枭熊集成版。当前发布 **1.0.191-dev**。稳定版仓库与部署保持独立。

- [安装开发版](https://obr.dnd.center/suite-dev/manifest-dev.json)
- [角色卡与单机版源码](https://github.com/FullPeople/DND-card-web)
- [单机角色卡与 Wiki](https://fullpeople.github.io/DND-card-web/)
- [最终发布记录](docs/WORKBENCH_RELEASE_191.md)
- [连续修改资源的183修复与验证边界](docs/WORKBENCH_RESOURCE_183.md)

## Worker 版

一个 Cloudflare Worker 同时提供扩展页面和接口，数据存在两个 SQLite Durable Object，战斗同步走枭熊自己的广播。

```bash
npm ci
npm run build:site
npm run dev:worker
```

`npm run deploy` 部署到自己的账户，`npm run package:overture` 生成 Overture 部署包（`dist-overture/`）。部署后在枭熊里安装 `https://<域名>/suite/manifest.json`。

| 变量 | 作用 |
| :-- | :-- |
| `UPSTREAM_ORIGIN` | 本地没有的角色卡从这里读取，默认 `https://obr.dnd.center` |
| `PASSWORD_LOGIN` | 密码登录：`open` 开放注册（默认），`closed` 关闭注册，`off` 停用；停用时必须配置 SSO |
| `ALLOW_GUESTS` | `true` 时房间内的玩家不登录也能使用背包和日志，默认关闭；认领房间仍需登录 |
| `OIDC_ISSUER`、`OIDC_CLIENT_ID`、`OIDC_CLIENT_SECRET`、`OIDC_NAME` | SSO，回调地址为 `https://<域名>/api/auth/callback` |

## 战斗

- 选中自己能控制的 token 后，底部出现战斗栏；按 `Y` 在画布上移动和攻击。
- 战斗栏下方按类型切换：全部、武器、法术、职业、物品、被动、自定义。点动作、附赠动作、反应或某一环法术位只看对应的技能；右键动作点切换已用。
- 拖动技能可换位、移到别的分区、装到近战或远程武器位，悬停在「自定义」上再放下就加入自定义栏，从自定义栏拖出去即移除。分区之间的竖线、栏的右边缘和左侧握把分别调整分区宽度、总宽度和位置。布局按角色保存在本机。
- 悬停技能看伤害、检定和距离，悬停头像看属性与豁免。施放可升环的法术时，在顶部选环阶。
- 移动、攻击、豁免、施法、伤害和回合都经过同一个事件引擎。有人能做出反应时，对方屏幕弹出询问，30 秒不选视为放弃。
- 悬停技能时，会消耗的动作点和法术位闪烁。选中移动工具后画出本回合还能走到的范围，移动力条标出这一步花掉多少、剩多少。
- 背包按类别筛选、搜索和整理，拖到装备槽或双击即装备，占用同一槽位的旧装备自动卸下，攻击列表和护甲等级随之更新。负重超过上限时速度降为 5 尺。物品可从内容库搜索添加，也可拆分、丢弃、转移给队友或公共仓库。改动背包需要登录，允许访客时不需要。
- 法表里点法术切换预备，从内容库搜索加入，或移除。
- 检定面板包含十八项技能、六项属性和豁免，可设优势、加值、DC 和暗骰。主持人可对选中的多个角色掷骰，或要求玩家自己掷。
- 主持人面板对选中的单位增减生命、临时生命、状态、金钱和物品。主持人能移动任何单位，直接拖动也会记录。
- 记录按战斗、检定、移动、物品筛选，可撤销和导出 Markdown。
- 「记录 → 齿轮」可导入图标包：选择 ZIP 或多张 PNG、WebP，按英文名匹配法术和物品，图片只存在当前浏览器。
- 主持人用「捣蛋鬼在哪？」画陷阱或环境区域：伤害、攻击或豁免检定、附加状态、察觉 DC、困难地形，在进入、回合开始或回合结束时结算。
- 主持人在战斗栏的火焰图标里造成伤害：选预设或填写，掷骰后显示每个目标的结论，可改判再应用。
- 带下划线的词悬停或点击可看不全书原文；右键技能看不全书里的该技能。
- [规则插件写法](docs/BATTLE_RULES.md)

## 构建

使用兼容 Node.js 22 的环境。在本项目和 DND-card-web 分别运行 `npm ci`，将 `DND_CARD_WEB_ROOT` 设为网页源码绝对路径，再运行 `npm run build:workbench-dev`。产物为 `dist-workbench-dev`。房间权限与数据持久化仍由 Suite 和服务端校验，前端缓存不能绕过冲突保护。

## 验证

183：10项真实 SDK / 双 iframe 受控测试、13项运行状态回归、32项通知回归通过。网页源项目另有117项核心测试、36项维护中的浏览器发布验收和单机离线测试。真实多人房间网络延迟仍需实测。

## 许可

本仓库既有 Suite 源码保持 [GPL-3.0](LICENSE)。分离的 DND-card-web 使用其仓库内的项目专用非商用共享源码许可，不能将两者的许可混为一谈。依赖与资源保留各自许可。战斗图标来自 [game-icons.net](https://game-icons.net)，按 [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) 使用。
