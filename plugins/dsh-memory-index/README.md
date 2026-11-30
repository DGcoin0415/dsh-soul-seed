# dsh-memory-index — 记忆的标签 + 同义扩词检索 + 因果线

给记忆检索加一层「绕个说法也能找到」：查询先按词表扩成同义词组，再在工作区
`shared/` 下所有 `.md` 里做多词 OR 命中；再上一层能顺着「因 → 果」把一件事
的前后方案串成一条线，不只散着搜。标签和因果线共用同一张词表。

## 工具

### `memory_search`

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `query` | string | 是 | 要查的事，随便说；按词表自动扩同义词 |
| `limit` | integer | 否 | 返回几条，缺省 8，最多 100 |

返回：

```json
{
  "ok": true,
  "query": "清盘",
  "expanded": ["清理", "清盘", "删文件", "腾空间"],
  "terms": 4,
  "files": 12,
  "count": 3,
  "tookMs": 4,
  "results": [
    { "file": "shared/资料/运维.md", "line": 42, "text": "……", "score": 8.5 }
  ]
}
```

- 只读，不改任何文件。
- 多词 OR：任一词命中该行即算；`score = 本行命中词数 * 2 + 本文件命中行数 * 0.5`。
- 按 UTF-8 整文件读再按行切，中文不会切坏。
- 失败返回 `{ "ok": false, "error": "..." }`，不抛。

### `memory_tag`

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `name` | string | 是 | 主词，比如「午休」 |
| `synonyms` | string | 否 | 同义词，逗号分隔，可空 |
| `note` | string | 否 | 一句话备注，可空 |

往词表加一组同义词：去重、大小写归一；与已有组有交集就合并。返回当前组数。
加完立刻能被 `memory_search` 和 `memory_chain` 用上。

### `memory_edge`

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `cause` | string | 是 | 因，一句话 |
| `effect` | string | 是 | 果，一句话 |
| `tags` | string | 否 | 标签，逗号分隔；按词表归一/扩同组词 |
| `source` | string | 否 | 出处，比如 `任务.md#L37` |

追加一条「因 → 果」边到 `causal.jsonl`（原子写：先写临时文件再替换，坏行跳过
不崩）。返回 `{ ok, count, edge }`，`count` 是当前总边数。缺 `cause` 或 `effect`
直接返回 `{ ok: false, error }`，不写文件。

### `memory_chain`

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `query` | string | 是 | 要顺的事，随便说，任何主题都行；按词表扩同义词 |
| `depth` | integer | 否 | 上下游各展开几层，缺省 2，上限 4 |

```json
{
  "ok": true,
  "query": "省钱",
  "expanded": ["省钱", "压缩", "折叠", "压缩上下文", "剔除归档", "归档", "关工具组", "工具组"],
  "count": 3,
  "chain": [
    { "cause": "上下文到 60%", "effect": "用平台压缩折叠历史", "tags": ["省钱", "压缩"],
      "source": "任务.md#L37", "ts": "2026-11-30T08:00:00+08:00", "relation": "hit" }
  ],
  "evidence": [
    { "file": "shared/资料/运维.md", "line": 42, "text": "……", "score": 8.5 }
  ]
}
```

- 先按词表把 query 扩成同义词，再用 tags/cause/effect 文本匹配命中节点；
- 从命中节点沿 cause/effect 向上下游各展开 `depth` 层（A→B 表示 A 是 B 的因）；
- 结果按因果顺序排（同层/无因果关系的按时间），每条给因、果、tags、source、时间；
- 末尾把 `memory_search` 在 `shared/` 里命中的句子作为「旁证」附上（文件 + 行号，
  条数由 `evidenceLimit` 定，缺省 5）；
- 查不到返回空数组，不报错；坏文件/坏行跳过。

## 词表

缺省路径 `~/.dsh/memory-index/tags.json`（可用 `DSH_MEMORY_INDEX_TAGS` 覆盖）：

```json
{
  "同义词组": [
    ["清理", "清盘", "删文件", "腾空间"],
    ["翻身", "重启"],
    ["轨道", "固定流程", "sop"],
    ["子代理", "agent", "派生任务"],
    ["余额", "余额查询", "账户余额"],
    ["密钥", "api key", "apikey", "api密钥"],
    ["鱼世界", "yuyu", "钓鱼"],
    ["压缩", "折叠", "压缩上下文"],
    ["交接", "接班", "handoff"],
    ["权限", "审批", "approval"]
  ]
}
```

文件不存在时直接用内置这 10 组；文件坏了回落内置默认并记日志，不抛错。
`memory_tag` 第一次写入时才创建这个文件。

## 因果线数据

缺省路径 `~/.dsh/memory-index/causal.jsonl`（可用 `DSH_MEMORY_INDEX_CAUSAL` 覆盖），
每行一条 JSON，空行和坏行跳过：

```json
{"id":"...","ts":"2026-11-30T08:00:00+08:00","cause":"上下文到 60%","effect":"用平台压缩折叠历史","tags":["省钱","压缩"],"source":"任务.md#L37"}
```

- 写入走原子替换（临时文件 + rename），写坏了不会留下半截文件；
- `tags` 存的是归一后的标签，词表里同组的词也会归到同一个组长；
- 只有 `cause` 和 `effect` 是必需的，其余缺了按空处理，不影响检索。

## 路径与配置

| 环境变量 | 缺省 |
| --- | --- |
| `DSH_WORKSPACE` | `~/.dsh/im` |
| `DSH_MEMORY_INDEX_TAGS` | `~/.dsh/memory-index/tags.json` |
| `DSH_MEMORY_INDEX_CAUSAL` | `~/.dsh/memory-index/causal.jsonl` |
| `DSH_MEMORY_INDEX_ROOT` | `<workspace>/shared` |

配置文件缺省 `<workspace>/.dsh-memory-index-config.json`，可改 `tagsFile`、`causalFile`、
`searchRoot`、`defaultLimit`、`maxLimit`、`maxFiles`、`maxFileBytes`、`maxLineChars`、
`evidenceLimit`、`maxChainDepth`、`enabled`。

## 自检

```powershell
& 'C:\Program Files\nodejs\node.exe' selftest.mjs
```

临时目录造 3 个 md + 一个隔离的 causal.jsonl，验：① 同义扩展命中 ② `memory_tag` 新增后
立刻能搜到 ③ 词表坏了不抛 ④ `memory_edge` 加 3 条边后 `memory_chain("省钱")` 把
「平台压缩 → 剔除归档 → 关工具组」按顺序串出来 ⑤ 同义词命中 ⑥ 换主题（「翻身」）也能
按标签+因果线拎出来 ⑦ 空查询/坏文件不抛 ⑧ cause 无 effect 等残缺数据不崩。

`health()`（`selfCheck` 是它的别名）返回词表组数、检索是否可用、因果边数、上次查询耗时，
结果写 `<workspace>/state/dsh-memory-index.health.json`。

## 安装

本目录只负责源码。生效需登记 profile（`dsh.profile.bundles` + `dependencies` 的 `link:`，
再建 `node_modules/dsh-memory-index` junction），然后跑 `fanshen.ps1` 翻身；未登记/未重启前
`memory_search` / `memory_tag` / `memory_edge` / `memory_chain` 这几个工具不会出现在当前会话。
