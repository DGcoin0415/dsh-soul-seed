# dsh-evolve · 自进化（通用）

> 2026-12-09 master 定：这个算通用插件——引擎跟具体主体解耦，谁都能接。

## 干什么

按主体收本机证据 → 查问题 → 只在白名单内调参数（有界、可回滚）→ 要人批的写待批清单。
**全程本地，不调模型、不花 token。**

## 三层

1. **参数（能自动）**：只动主体声明的白名单键，各有上下界；每次改都进历史，可一键回滚；同一天只调一次（防手动连跑把值越推越远）。
2. **规矩（要人批）**：查出的问题写成待批条目，落主体指定的文件，只增不删。
3. **代码（不自动改）**：只出候选，改代码照旧要走自测 + 重载。

## 工具

```
evolve action=run      跑一轮（默认主体 yuyu）
evolve action=dry      干跑（只看不改）
evolve action=status   看当前参数、上次结果、可回滚记录
evolve action=rollback 回滚最近一次参数调整
evolve action=subjects 列出已注册主体
```

## 接一个新主体

**方式一：写一段 JSON（不用改代码、不用重启）**

编辑 `~/.dsh/evolve/subjects.json`：

```json
{
  "subjects": [
    {
      "name": "notify",
      "title": "推送",
      "enabled": true,
      "stateFile": "C:/Users/x/.dsh/notify/state/notify.json",
      "logFiles": ["C:/Users/x/.dsh/notify/log/boot.log"],
      "configPath": "config",
      "paramBounds": { "gapMin": [2, 30] },
      "stateDir": "C:/Users/x/.dsh/notify/state",
      "suggestFile": "C:/Users/x/.dsh/im/shared/资料/进化建议-推送.md",
      "patterns": { "idle": ["空转"], "cmdFail": ["推送失败"] },
      "routines": [{ "name": "早报", "test": "早报" }],
      "didRegex": "做过\\s*([^\\n]*)"
    }
  ]
}
```

`enabled: false` 就先放着不跑。只有 `paramBounds` 里列出的键会被自动调。

**方式二：代码注册**

```js
import { registerSubject } from '../dsh-evolve/index.js'

registerSubject('mysubject', {
  subject: {
    name: '我的主体',
    paramBounds: { gapMin: [2, 15] },
    historyKey: 'evolveHistory',
    markerKey: 'lastEvolveDay',
    routines: [{ name: '吃', test: /吃/ }],
    stateDir: '.../state',
    suggestFile: '.../进化建议.md',
    collect: ({ day, now }) => ({ logLines, ledger, state, plan, did, visited }),
  },
})
```

## 鱼世界主体

在 `dsh-yuyu-world/lib/evolve.mjs`：证据取 boot 日志、ledger、wake、plan、incidents、world_now 的「做过/到过」；
参数白名单 `idleMin / gapMin / urgentGapMin / dayMax / remindAheadMin / homeBufferMin`；
固定点：吃 / 菜园 / 洗漱。夜里 21:40 由 wake-tick 自己跑一次。

CLI（手动）：`node im/evolve.mjs [--apply] [--status] [--rollback] [--force]`。
