# dsh-slim-context v0.5.0 · 工具批次归档 + 阈值 70→45 + 稳定前缀模板（测试报告）

日期：2026-11-28　执行：子代理 slim-idle　插件目录：`C:\Users\Administrator\.dsh\plugins\dsh-slim-context`
**状态：代码改完，`selftest.mjs` 249/249、`bench.mjs` 134/134 全绿；没有装进 `profiles\desktop`，没有重启正在跑的 DSH，没动 `shared/` 内容文件。**

---

## 一、这一轮改了什么

1. **工具批次归档**（master 21:10 定，`lib/idle.mjs` 里的 `planToolBatchArchive`）：一个真人轮里跑完的工具调用 ≥ `toolBatchMinCalls`（默认 8）次，或工具输出累计 ≥ `toolBatchMinChars`（默认 3 万字），就把这条链较老的那段归档，保留最近 `toolBatchKeep`（默认 3）对「tool-call + 结果」。补上「只有一个真人轮的长任务归档不到」的盲区。
2. **配对不拆**：tool 结果必须和它的 assistant tool-call 同生共死；一段区间里只要碰到被钉住的节点（system/注入/占位/当前轮/最近工具对/未完成的调用），整对保留，绝不留下孤儿 tool 结果。
3. **阈值 70 → 45**（master 21:11 定）：`pressureStartPct: 70`、`pressureTargetPct: 45`，一次只砍 25 个点；迟滞照旧（压完 ≤45 不动，涨回 70 才再压）。`plan.mjs`、`trim.mjs`、`cordis.patch.yml`、README、测试断言和文案全部同步。
4. **稳定前缀模板**（master 21:13 定，新增 `lib/prefix.mjs`）：
   - `splitStablePrefix()`：把开头连续的 system prompt + 每轮注入块（根页/说话规矩/人设卡/记忆）切成「模板段」，超出 `prefixTemplateMaxChars`（默认 12000）只取前段（整条切，不切半条）。
   - 归档落 surface 前加硬闸门：`applyRuns` 里任何一段只要起于模板段以内就整段跳过；占位只能落在模板之后的对话区。
   - **占位文案确定性**：`buildPlaceholder` 去掉按天的 `dropped-YYYYMMDD.jsonl` 文件名，改成固定文案 `原文在归档（dropped-*.jsonl）`；`makePlaceholderMessage` 的 id 由文案 sha256 前 16 位生成（`slim-xxxxxxxxxxxxxxxx`），不再用随机 UUID。同一段内容压两次，占位 JSON 字节完全一致。
   - `segmentMessages()` / `hashSegment()` / `compressionCost()`：把消息切成模板段 / 占位段 / 对话段，逐段算 sha256，并估算一次压缩后「模板之后要重算多少字符/token」。

---

## 二、工具批次怎么判定（`lib/idle.mjs`）

| 点 | 规则 |
|---|---|
| 范围 | 只动**当前真人轮内部**（最后一条真 user 之后），不碰更老轮次（那由整轮归档管） |
| 门槛 | 跑完的工具调用 ≥ `toolBatchMinCalls`（默认 8）**或** 工具输出累计 ≥ `toolBatchMinChars`（默认 30000 字，0 = 只按次数） |
| 保留 | 最近 `toolBatchKeep`（默认 3）对「assistant tool-call + tool 结果」完整保留；未跑完的最后一对也不动 |
| 归档 | 较老的每一对连同它的 tool 结果成组进候选；区间里有任何钉住节点（system/注入/占位/当前轮/最近工具对）就整对跳过 |
| 落盘 | 复用现有 `appendDropped` + `buildPlaceholder` + `buildToolDigest` + `surfaceOp: replace`；占位文案确定性 |
| 只归一次 | 沿用会话水位线 `watermarkSeq`：只归档 seq 大于水位线的区间，水位线只前进 |
| 交接 | 每次真的归档写一次交接，`trigger: 'tool-batch'`（和整轮一起触发时写 `combined`） |

和其它触发的关系：任务办完 / 结束语 / 闲置先走整轮归档；整轮不动或不够时（典型是只有一个真人轮的长任务），同一轮 pre-step 里紧接着用工具批次补；整轮归档后重新读 surface 再算批次，不会按旧位置重复切。

---

## 三、稳定前缀模板怎么落地

- **模板段**：`splitStablePrefix()` 取开头连续 `classify` 为 `system` / `injected` 的消息（顺序原样保留）。工具定义（tools schema）不在 messages 里，靠「模板永远在最前、压缩只往模板后面插占位」保证顺序。
- **压缩只动对话区**：`applyRuns` 先算 `templateEnd`，任何 `run.start < templateEnd` 的区间直接丢弃；占位只能替换模板之后的区间。
- **占位确定性**：
  - 文案 = `已裁 N 条：用户 x / 助手 y / 工具 z，最早「…」 最晚「…」；原文在归档（dropped-*.jsonl）`；不含日期、时间、随机号、第几次压缩。
  - `id = slim-` + 文案 sha256 前 16 位；同文案同 id。
- **统计口径**：`compressionCost(before, after)` 从模板后第一个不同的位置起，把之后所有字符算作「要重算」；`recalcTokens = ceil(chars / 2)`（中文约 1.5 字/token、英文/代码约 3.5 字/token，取 2 字/token 的粗估）。

---

## 四、配置（都在 `cordis.patch.yml`）

| 配置 | 默认 | 含义 |
|---|---|---|
| `pressureStartPct` / `pressureTargetPct` | `70` / `45` | 起裁线 / 一次压到的目标（一次砍 25 点） |
| `enableToolBatchArchive` | `true` | 工具批次归档总开关 |
| `toolBatchMinCalls` | `8` | 当前轮跑完几次工具调用就动手 |
| `toolBatchMinChars` | `30000` | 或工具输出累计多少字也动手；0 = 只按次数 |
| `toolBatchKeep` | `3` | 最近几对「tool-call + 结果」完整保留 |
| `stablePrefixTemplate` | `true` | 稳定前缀模板总开关 |
| `prefixTemplateMaxChars` | `12000` | 模板最多算多少字符，超了只取前段 |

---

## 五、测试怎么跑、数字多少

```powershell
$bat = Join-Path $env:TEMP "run-slim.cmd"
@'
@echo off
set ELECTRON_RUN_AS_NODE=1
"F:\dafeiyu\DeepSeek Harness.exe" %*
exit /b %ERRORLEVEL%
'@ | Set-Content -Path $bat -Encoding ASCII
$P = "C:\Users\Administrator\.dsh\plugins\dsh-slim-context"
cmd /c "`"$bat`" --check `"$P\index.js`""
cmd /c "`"$bat`" `"$P\selftest.mjs`""
cmd /c "`"$bat`" `"$P\bench.mjs`""
```

| 测试 | 结果 |
|---|---|
| `node --check`（index.js + 10 个 lib） | **11/11 通过**，exit 0 |
| `selftest.mjs` | **249 通过 / 0 失败**（上一版 227；新增第 16 节工具批次 10 条 + 第 17 节前缀模板 12 条） |
| `bench.mjs` | **134 通过 / 0 失败**（上一版 87；新增 Q/V 等 **47 条**） |

### bench 新增场景与断言数（全部有断言）

| 场景 | 断言数 | 关键断言 |
|---|---|---|
| Q 一轮 12 次工具调用 | 13 | 归档 9 对（18 条）、保留最近 3 对；只剩 3 条工具结果；孤儿 0、空 0、顺序 0；当前轮 user / 注入块 / system 都在；占位含「已裁」；交接写「工具批次归档」 |
| R 一轮只有 7 次 | 3 | 不到门槛一条不动（`archives=0`、`appended=0`），规划 `qualified=false`，工具结果还是 7 条 |
| S 工具批次归档后追问 + 又一次工具调用 | 5 | 追加「下一轮 user + tool-call + 结果 + assistant」后：孤儿 0、空 0、顺序 0；新一问一答都在；新一轮只有 1 对工具，不再触发 |
| T 连续两次 pre-step | 4 | 归档次数恒为 1、append 不涨；state 水位线 > 0；交接只写一次 |
| U 真实会话只读回放 | 5 | 挑一条已结束、工具调用多的会话：孤儿 0、空 0、顺序 0；归档段数 ≥1；保留 3 对 |
| V 稳定前缀模板 · 连压 5 次 | 17 | 模板段 5 次 hash 全同；每次都判稳定；同一位置占位 5 次 hash 全同；占位在模板之后；同一段内容压两次占位 JSON 完全一致；重算字符 >0 且小于压缩前总量 |

原有 A/B/C/C2/H/I/J/K/L/M/N/O/P/D 共 87 条断言保持全绿（B 21、H 10、J 9 等，阈值断言已改 70/45）。

### selftest 新增

- 第 16 节（10 条）：工具批次默认 8 次 / 3 万字 / 留 3 对；12 次 → 归档 9 对 18 条且归档后体检无孤儿/无空；7 次不到门槛且候选为空；保留 1 对时归档 11 对；4 次但输出 8 万字 → 合格并归档 1 对；未完成的最后一对不计数、不归档。
- 第 17 节（12 条）：模板默认开 / 12000 字；切出开头连续 system+注入块；超字数只取前段；模板索引；同一段内容压两次占位 JSON 一致、id 是内容 hash、文案不带日期；分段（模板/占位/对话）；压缩代价模板稳定且重算字符 > 0。

---

## 六、对话是否正常（孤儿 / 空消息 / 顺序）

**结论：正常。** J/K/N/O/Q/S/U 都在归档后跑同一套体检，断言为 0：

1. **孤儿 tool 结果 = 0**：J/K/Q 各 1 条显式断言为 0；N/O 断言 `problems=[]`；U 真实会话断言 0。工具批次规划把 assistant tool-call 和它的 tool 结果成组处理，任何一边被钉住就整对保留。
2. **空消息 / 空 content = 0**：同一套体检逐条检查；J/K/Q 显式 0，U 真实会话 0。
3. **角色顺序问题 = 0**：tool 结果必须有对应 tool-call，user/system 不许插在工具对中间；J/K/Q/U 全 0。（真实 DSH 会话里 system 消息会出现在历史中段，这是它本身的形态；体检只看工具对和空消息，不把它误判成问题。）
4. **停工具后能接话**：K 和 S 都在归档后的 surface 上追加「下一轮 user + 工具调用 / assistant 回复」，再跑同一套体检（0/0/0），并断言新一问一答都在、老工具摘要还在。
5. **当前轮和注入块**：J 断言最后一条是当前轮 user、注入块数前后一致、system 还在；Q 断言当前轮 user 还在、注入块一条不少。

### 长任务单轮也能归档（新结论）

- bench Q：**1 个真人轮、12 次工具调用 → 归档 9 对（18 条），保留最近 3 对**，孤儿 0/空 0/顺序 0；R：7 次调用一条不动。
- bench U（真实会话只读回放，`57e17e6e-…`）：**165 条消息 / 63 次工具调用 / 归档 60 对（10 段 / 140 条）/ 保留 3 对 / 孤儿 0**。
- 工具输出按字数触发也测了（selftest 第 16 节）：4 次调用、8 万字输出 → 归档 1 对。
- 也就是说：以前「只问一轮」的长任务永远归不到，现在只要工具链够长，就会边跑边把老批次收走。

---

## 七、稳定前缀模板：连压 5 次的 hash 结果

bench V 用「模板（system 4000 字 + 两段注入）+ 轮次对话」模拟连续 5 次压缩，每次压缩后把消息切成模板段 / 占位段 / 对话段并逐段算 sha256：

| 第几次 | 模板字符 | 模板 hash（前 10 位） | 首个占位 hash（前 10 位） | 模板占压缩前比例 | 重算字符 | 估算重算 token |
|---|---|---|---|---|---|---|
| 1 | 5560 | `ecae0cdcec` | `14ffcdddbc` | 59.3% | 722 | 361 |
| 2 | 5560 | `ecae0cdcec` | `14ffcdddbc` | 80.3% | 720 | 360 |
| 3 | 5560 | `ecae0cdcec` | `14ffcdddbc` | 79.4% | 720 | 360 |
| 4 | 5560 | `ecae0cdcec` | `14ffcdddbc` | 78.5% | 720 | 360 |
| 5 | 5560 | `ecae0cdcec` | `14ffcdddbc` | 77.6% | 720 | 360 |

- **5 次都完全一致的段**：模板段（system + 注入块，5560 字，hash 固定 `ecae0cdcec`）；同一位置的第一个占位（hash 固定 `14ffcdddbc`）。
- **每轮会变的段**：对话段的尾部（新加轮次），以及新增的占位（第 2 次起占位个数 2→5，多出来的是新归档的内容，正常）。
- **压缩一次的缓存代价**：模板之后只有约 **720 字符**需要重算，约 **360 token**（按 2 字/token 粗估）；模板 5560 字（占压缩前 59–80%）的缓存全部保住。compress 前总量越大，模板兜住的比例越高。
- 结论：把模板锁在 system + 每轮注入块（以及不在 messages 里的工具定义保持最前），压缩只动模板后的对话区，确实能把「整段缓存冲掉」缩小到「模板后那一小段」。工具列表本身增删仍会让缓存前缀失效，这部分模板兜不住（见风险）。

---

## 八、desktop profile 没被碰（自证）

| 证据 | 数值 |
|---|---|
| desktop 全量文件 SHA256（18496 个文件） | 改前/改后逐行 `Compare-Object`：**identical=True**（18496 = 18496） |
| `profiles\desktop` 目录 mtime | `2026-11-28 20:40:56.171`（本轮开始到结束没变） |
| `profiles\desktop\cordis.patch.yml` mtime | `2026-11-28 20:40:56.161`（没变） |
| `profiles\desktop\node_modules\dsh-slim-context` | **不存在** |
| `profiles\desktop\package.json` 搜 `slim` | 0 条 |
| 测试落盘位置 | 全部 `%TEMP%\slim-bench-*` / `slim-ctx-*`；没写 `shared/` |

---

## 九、还剩什么风险

1. **工具批次门槛**：8 次 / 3 万字是主会话定的默认值；工具调用多但单条输出很小的会话，要等满 8 次才归档；反之单条巨大的输出会提前触发。两个阈值都可配。
2. **工具批次只动当前真人轮**：更老的轮次仍由整轮归档处理；如果一段长任务跨了很多真人轮，会先整轮归档，再做批次。
3. **模板不覆盖工具定义**：tools schema 不在 messages 里，模板只能保证「顺序最前、压缩不插队」；工具列表本身增删仍会让缓存前缀失效。
4. **模板截断**：`prefixTemplateMaxChars` 超限只算前段；如果真实 system+注入块长期超过 12000 字，模板段会少算一部分，报告里的「模板兜住多少」会偏保守。
5. **占位 id 由文案 hash**：同一段内容重复压两次会得到同一个 id；同一 surface 里出现两条完全同文案的占位属于异常情况（正常不会，因为每次归档的内容不同）。
6. **任务.md / 结束语 / 闲置判定**：同一条文字被改写不触发「办完」；结束语是关键词匹配（问句已排除，变体可配）；DSH 重启后第一次开口可能判断不出闲置。
7. **没装 desktop、没重启**：真机端到端（真实会话里 20 分钟闲置 / 任务办完 / 工具批次 / 模板缓存命中）还没跑；测试 profile `slimtest` 里的插件拷贝仍是 v0.3.0，未同步。
8. **和 `dsh-misa-soul` 自己的上下文裁剪仍可能重叠**：不在本轮范围，未改、未重启。
