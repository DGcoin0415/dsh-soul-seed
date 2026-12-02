# dsh-intent-map

把 master 的日常说法映射到「他到底想干什么 / 该用哪个插件、工具、命令」。纯本地规则匹配，不调模型、不出网、不花钱。

- 数据表：`C:\Users\Administrator\.dsh\im\shared\数据\意图表.json`
- 给人看的那张：`shared\资料\叫法对照.md`（只读，别改；加条目时两处一起加）
- 工具：`intent_lookup`（入参 `query`，可带 `limit` 1-3）
- 本地 CLI：`node intent.mjs "翻个身"`

## 装法

把整个 `dsh-intent-map` 目录复制进 `profiles\desktop\node_modules\`，再在 `profiles\desktop\cordis.patch.yml` 里加一条 insert（跟 `cordis.patch.yml` 写法一致）：

```yaml
- insert:
    - id: intent-map
      name: 'dsh-intent-map'
```

然后重启 DSH（`fanshen.ps1`，先问 master 点头）。装之前先 `node selftest.mjs` 跑绿。

## 工具用法

```
intent_lookup query="翻个身"
intent_lookup query="压缩" limit=2
```

返回按分数排序、最多 3 条，每条带：说法（aliases）、要什么（intent）、怎么做（action）、标签（tags）。
查不到明确回「表里没有」，**不许编**，问了也答「表里没有，你自己搜更快」。

匹配规则（`index.js` 的 `scoreEntry`）：

- 说法完全相同：1000
- 说法被包含（「翻个身」含「翻身」）：500 + 说法长度×2
- 查的词被说法包含（≥2 字才走这条）：300 + 词长×2
- 标签命中：120～200

## 表怎么加条目

在 `shared\数据\意图表.json` 的 `entries` 里加一条，四个字段必填：

```json
{
  "aliases": ["他的原话", "同义说法", "关键词"],
  "intent": "一句人话：他到底要什么",
  "action": "具体到插件/工具/命令，别写「看情况」",
  "tags": ["分类"]
}
```

注意：

- 一条里的 `aliases` 放 2～6 个，太宽会抢别的条目（单字说法只在完全相同才命中）。
- `action` 要能直接照做，写清楚工具名和参数。
- 加完跑 `node selftest.mjs`，再 `node intent.mjs "新说法"` 看一眼命中对不对。
- 文件必须 UTF-8 **不带 BOM**（`node bom-check.mjs` 查）。

## 配置

| 配置 | 缺省 | 说明 |
| --- | --- | --- |
| `DSH_INTENT_MAP_HOME` | `~\.dsh\im` | 工作区根，表、日志、自检都在它下面 |
| `DSH_INTENT_MAP_TABLE` | `shared\数据\意图表.json` | 表文件路径，可换 |
| `.intent-map-config.json` | 无 | `{ enabled, tablePath, maxResults }`，缺省全有值 |

日志：`state\dsh-intent-map.log`；自检结果：`state\dsh-intent-map.health.json`。

## 自检

`node selftest.mjs` —— 覆盖命中 / 多条命中 / 查不到 / 表文件缺失 / 坏 JSON / 空表 / 空 query / `health()`，全绿才 `OK`，否则退出码 1。
插件启动时也会跑一次 `health()`，只读不写坏东西，失败只记日志、不崩插件。
