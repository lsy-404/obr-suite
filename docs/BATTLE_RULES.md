# 规则插件

主持人在「记录 → 齿轮」安装、编辑和导出。插件是一份 JSON，随场景保存。

```json
{
  "id": "blood-price",
  "name": "血债",
  "version": "1.0.0",
  "statuses": [{ "id": "blood-price", "name": "血债", "color": "#a33b3b" }],
  "hooks": [
    { "on": "attack.before", "when": "attacker.bloodied && !ranged", "do": [{ "op": "advantage", "reason": "血债" }] }
  ],
  "reactions": [
    {
      "id": "blood-price", "name": "血债", "on": "damage.after", "cost": "reaction",
      "when": "isTarget && isFoe && distance <= 30 && has(self,'血债')",
      "do": [{ "op": "damage", "value": "1d8", "type": "黯蚀", "save": "con", "dc": "self.dc", "half": true }]
    }
  ]
}
```

其余字段：`settings.diagonal`（`5` 或 `5-10-5`）、`settings.opportunityAttacks`、`actions`（出现在技能栏）。

## 自动规则 `hooks`

| `on` | 可用效果 |
| :-- | :-- |
| `attack.before` | `advantage` `disadvantage` `bonus` `ac` `crit` `block` |
| `attack.hit` | `damage` `addStatus` `removeStatus` `heal` `log` |
| `save.before` | `advantage` `disadvantage` `bonus` `fail` |
| `check.before` | `advantage` `disadvantage` `bonus` `fail` |
| `damage.before` | `multiply` |
| `move.before` | `speed` |
| `turn.start` `turn.end` | `damage` `heal` `addStatus` `removeStatus` |

## 反应 `reactions`

满足条件时询问单位的控制者；`auto: true` 直接执行。

| `on` | 时机 | 能改变事件的效果 |
| :-- | :-- | :-- |
| `move.leave` | 离开触及范围 | |
| `spell.cast` | 施法 | `block` |
| `attack.hit` `attack.miss` | 命中骰之后、伤害之前 | `ac` `bonus` `block` |
| `save.failed` | 豁免失败 | `succeed` `bonus` |
| `damage.before` | 伤害写入之前 | `multiply` `bonus` |
| `damage.after` | 伤害写入之后 | |
| `turn.start` `turn.end` | 回合开始、结束 | |

任何时机都能用 `attack`（对触发者做一次武器攻击）、`damage`、`heal`、`addStatus`、`removeStatus`、`log`。

- `requires`：单位要有其中一个同名技能或特性。
- `cost`：`reaction`（默认）、`action`、`bonus`、`free`。
- `slot`：消耗不低于该环阶的最低可用法术位。
- 效果里的 `save` 和 `dc`：承受者先做豁免，成功则取消，加 `half` 则减半。
- 效果里的 `to`：`attacker`（触发者）、`target`、`self`（反应者）。

## 条件

支持 `&& || ! == != < <= > >= + - * / %`、括号，以及 `has(谁,'状态')`、`min`、`max`、`floor`、`ceil`。

- 单位 `self` `attacker` `target`：`hp` `maxHp` `ac` `speed` `side` `dc` `bloodied` `dodge` `hidden` `str`…`cha`
- 攻击：`distance` `ranged` `longRange` `threatened` `flanked` `cover` `crit` `total` `ac`
- 反应：`isTarget` `isAttacker` `isFoe` `isAlly` `distance`（到触发者）`near`（到目标）`byAttack` `amount` `has(damage,'火焰')`
