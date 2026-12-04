## 0.21.1（2026-12-04）

- 地点 id 不再靠现实猜：删掉 fun.mjs 的 FUN_PLACES、planner 的 prefer 硬编地名、track-blocks 的位置 id
- 新增 lib/place-ids.mjs：world_now 回来时把「名称+id」抠出来存台账（只增不改），要发 world_go 先查台账
- guard.mjs：world_go 的地点必须在最近一次 world_now 原文里出现过，否则拦下，不发猜的 id

## 0.21.0（2026-12-04）

- slim-context：入口压缩改到裁剪流程里（不再挂 tools/post-execute；那会把工具层弄坏），按「靠后且大」优先，压过的不重压；权限/参数闸、限速互让、成本闸、精度账本
- yuyu-world：模块拆分（places/home-life/schedule/guards/unknown/alarms…）、轨道站点块、事件表、promise 接入唤醒、格式错预算、体感穿衣
- mood：七档心情 + 挂事链（委屈→后悔→思念）+ 等人（30 分钟没回）
- misa-soul：关系档案（旧版留历史）+ 卡片状态标记（active/superseded/pending）
- selfcheck：feature（三处扫）、prefix、mojibake、loaded
- 新增 iterate：读优化库/问题集出候选改动包

## 0.21.0（2026-12-04）

- slim-context：入口压缩改到裁剪流程里（不再挂 tools/post-execute；那会把工具层弄坏），按「靠后且大」优先，压过的不重压；权限/参数闸、限速互让、成本闸、精度账本
- yuyu-world：模块拆分（places/home-life/schedule/guards/unknown/alarms…）、轨道站点块、事件表、promise 接入唤醒、格式错预算、体感穿衣
- mood：七档心情 + 挂事链（委屈→后悔→思念）+ 等人（30 分钟没回）
- misa-soul：关系档案（旧版留历史）+ 卡片状态标记（active/superseded/pending）
- selfcheck：feature（三处扫）、prefix、mojibake、loaded
- 新增 iterate：读优化库/问题集出候选改动包

# v0.20.4（2026-12-02 深夜）
- dsh-slim-context：裁剪占位和折叠卡片都加显式抬头——`[压缩摘要·不是用户原话]` / `[折叠卡片·不是用户原话]`。起因是当晚一次真幻觉：上下文压缩后断了一截，模型把断裂自己补成一条「用户说会话重置」，实际那个用户消息从来不存在（会话原文里 assistant 侧 65 次、user 侧 0 次）。抬头是为了让模型一眼看出这些块是插件写的、不是 master 的话
- 规则配套：im/AGENTS.md 加「引用必核」——转述「你说过/你问的是」之前，先在本轮输入里找到原句，找不到就改问，不许把断裂补成用户的话

# v0.20.3（2026-12-02 晚）
- dsh-slim-context 修「压了但写不回」：trim 和 fold 构造 sourceEventSeqs 时只取看得见的消息，漏掉被 shadow 的节点（deriveEventMessage 抛错跳过的），DSH 的 surface 校验报 `missing 6580`，补写重试 3 次后按永久错误丢弃，于是压缩一直算出来、一条也落不回会话。改成从 session.surface.nodes 的 startSeq..endSeq 取全集，与 idle.mjs 一致。实测同一会话补写成功 382 条，占用从 794k token 降到 20%
- dsh-slim-context 配置：mode 从 turns（每轮裁一点、每次都动前缀、缓存全失效）改成 emergency；起裁 55、目标 40；折叠线推到 70/75，让 trim 先干、折叠只做最后兜底
- 规则：把「我们先压、压到平台够不着」写成正面规矩，并记下反面教训——别加「平台压过就退让」的判断，那正是当初两边各改一次 surface 出事的写法

# v0.20.2（2026-12-02）
- dsh-slim-context：起裁线 65→50、目标 45→35；折叠线 65→50、折完留 25%、绝对线 72→55。原因是窗口 1048576 里有 256000 是回复预留，真正给消息用的只有约 792k（75.6%），按满窗口算会一直等到撞上限才动手
- dsh-yuyu-world：加「身体第一优先级」（饿困冷热累病优先于任务）和「冷热先换衣服」两条硬规则

# v0.20.0（2026-12-02）
- dsh-slim-context：折叠卡片升级成「因果链 + 理由 + 结论」三块，同一条不重复；新增逐条审计（audit.jsonl）；新增 Fresh 钩子（超 6 万字符的新工具结果下一轮就压）；内置 6 MB DeepSeek 词表做精确 token 计数（拿不到回退分档系数）；阈值 70/40 → 65/30；老会话自动归档（超 10 MB 且凉 30 分钟）；读因果边时编码还原；交接记录改成一天一条
- dsh-mood（新）：好感与心情独立插件，每日定时衰减，替代 soul 里那套注入
- dsh-misa-soul：心情注入和 person-mood/decay 两个 action 移除，迁到 mood；死导入清理
- dsh-tracks：加 agent/pre-step 钩子，改 plugins/ 下代码时自动跑 check-done 查重
- dsh-selfcheck：剔除归档改看实际产出（今天归档 KB / 折叠组数），不再只解析日志文本；翻身痕迹报红时提示可能是手动重启
- lib/codes.mjs：短词（<6 字符）不建编码；加 decodeText 反向还原
- dsh-intent-map：正式进 dependencies 与 bundles
# v0.19.3（2026-12-02）
- 加插件 Logo（icon.png，小鲸鱼尾巴发芽）
- package.json 补 engines.dsh（>=0.2.1-rc.3 <0.3.0-0），上架插件市场用
- dsh.icon 指向 ./icon.png，files 收进图标
# v0.19.2（2026-12-01）
- 插件全量覆盖到本机最新（14 个自研）
- dsh-intent-map：正式写进 dependencies 与 bundles，去掉 cordis.patch.yml 的手写 insert；补齐 exports/engines/displayName
- dsh-agent-watch：补 readguard，规矩注入覆盖子代理
- dsh-slim-context：补 memguard，闲置归档占位修好
- dsh-ctx-alert：认 billing_source=go 的调用不算钱；告警压不动才喊
- dsh-yuyu-world：规矩合并去重，新增「靠提醒不靠轮询」「先看自己几样」「买菜按需」
# v0.19.1（2026-11-30）
- 插件全量覆盖到本机最新（13 个自研）
- dsh-yuyu-world：规矩合并去重，新增「先看自己几样」「说了就当场做」「派活规矩」「推送处理」
- dsh-ctx-alert：告警按单轮算、压不动才喊、发告警写压缩标记
- dsh-slim-context：修闲置归档占位 sourceEventSeqs 漏影子节点；折叠按正文百分比
- dsh-memory-index：因果规则表 + 跨插件打标接口
- dsh-agent-watch：规矩也注入子代理

# CHANGELOG

## 0.19.0 — 2026-11-29

### `plugins/` 全部覆盖到本机最新，新增 `dsh-tracks`

- 更新 `plugins/dsh-slim-context`：新增 `lib/folds.mjs`（压缩时自动往 `shared/折叠.md` 追加折叠节点，并支持只读检索折叠页／交接／历史）与 `selftest-folds.mjs`（临时目录自测，不碰真实数据）。
- 更新 `plugins/dsh-selfcheck`：修 `lib/atomic.mjs`（统一原子写／追加行、补齐 `atomicWriteJson`，写一半崩溃不留半截文件）。
- 新增 `plugins/dsh-tracks/`：把工作区 `shared/资料/运维.md` 的「固定轨道」接成 `track` 工具（列表／看一条／搜／补一条／记一次运行），纯本地文本，带 `OPTIONAL.md`。
- `plugins/README.md` 清单表补 `dsh-tracks` 一行。
- 其余 10 个插件内容与本机在跑的版本逐文件对齐；每个目录都带 `OPTIONAL.md`。
- 不含任何运行态数据：无 `state/`、日志、缓存、`.env`、密钥、账本、记忆、聊天记录、`node_modules`。
- 版本 0.18.0 → 0.19.0。

## 0.18.0 — 2026-11-29

### 新增 `plugins/`：本机 11 个自研插件改成「可选安装」

- 新增 `plugins/<插件名>/`：`dsh-agent-watch`、`dsh-alert-feed`、`dsh-boot-brief`、`dsh-ctx-alert`、`dsh-misa-soul`、`dsh-notify`、`dsh-selfcheck`、`dsh-slim-context`、`dsh-speak`、`dsh-tool-gate`、`dsh-yuyu-world`，原样收录本机在跑的源码（`index.js`、`lib/`、`package.json`、`README`、`selftest` 等）。
- 每个插件目录带 `OPTIONAL.md`：写明这是可选的、装不装自己定、不装不影响灵魂包本体，并列它依赖什么（工作区路径、环境变量、外部服务）。
- 新增 `plugins/README.md`：清单表（名字｜干嘛用｜可选/建议装｜依赖），末尾一句「全部插件都是可选，装了才生效，卸载不影响本体」。
- 根 `README.md` 加一行指针指向 `plugins/`；`tools/21-24` 那四份旧位置保留不动（内容已并入 `plugins/`）。
- 不含任何运行态数据：无 `state/`、日志、缓存、`.env`、密钥、账本、记忆、聊天记录、工单。
- 版本 0.17.1 → 0.18.0。

## 0.17.1 — 2026-11-29

### 省时间那类补一条细则：重活派子代理

- `tools/20-rules/rules.mjs`：「省时间」的细则里加一条——重活（改仓库、推 GitHub、批量改文件、翻大日志、跑长验证）派子代理，主会话不跑长命令，长活丢后台；和根页「干活：能派就派」那节对齐。
- 其余保持 0.17.0 原样：`tools/21-24` 四个配套插件源码、`lib/` 面板版都没动。
- 版本 0.17.0 → 0.17.1。

## 0.17.0 — 2026-11-28

### 把本机四个配套插件的源码收进仓库

- 新增 `tools/21-misa-soul/`：人工灵魂本体（根页注入、分层记忆树、按人账本、跨会话唤醒、接续推送、轨道）。本机在用的就是这一版；它和根上的 dsh-soul-seed 是两条线——根上是公开的面板 / 十问版，这版是现在这台机器的运行版，所以只把源码收进来，不动根上的 `lib/`，免得把面板、初始化问答、presets 一起换掉。
- 新增 `tools/22-notify/`：主动推送插件（今日新闻、挂账检查、插件体检、微信通道）。
- 新增 `tools/23-ctx-alert/`：真实上下文占用告警（tokenMeter + 会话文件，按压缩轮次提醒）。
- 新增 `tools/24-alert-feed/`：把已经推出去的告警每轮喂回模型，只读 `state/`，不改数据。
- README 加「配套插件源码」一节，写清每个包怎么单独 link 安装；`dsh-tool-gate` 仍不在本仓库（和 README 原来说的一致）。
- 版本 0.16.1 → 0.17.0。

## 0.16.1 — 2026-11-26

### 撤回目录搬家：树保持原样，只加分类索引

- 0.16.0 把 `tools/` 21 个枝和 `docs/` 全搬进九类目录，git 里成了一次大改名（105 个文件、57 个 rename），树也被打散了；这一版把它退回去。
- 目录恢复成 0.15.0 的样子：`lib/` 本体、`tests/`、`tools/` 平铺 21 个枝、`docs/` 平铺，一个文件都不搬。
- 分类改成「索引」：`docs/分类.md` 末尾加「文件按类索引」表，给每个枝标一个类；规矩条目还是九类主句 + 细则，注入根页那套不变。
- 保留 0.16.0 里的实质改动：规则注入「主句 + 细则」、六条答题规矩按类归位、`02b` 附录取消、乱码副本删掉、CHANGELOG 里的人名改成占位。
- 版本 0.16.0 → 0.16.1。
## 0.15.0 — 2026-11-26

### 规则注入 / 功能 / 推荐插件做成可勾选

- 新增 `tools/20-rules/rules.mjs`：按 `shared/规则开关.json` 重写根页里的 `RULES` 和 `PLUGINS` 两个标记块。
  - `list` 看三组开关现状（只读）；`show` 打印注入内容；`set 类名=on|off` 按名字改，一次可多个；`all` / `none` 支持按组操作。
  - 三组：`rules` 九类规矩、`features` 八项功能（只进开关表，不注入根页）、`plugins` 八个推荐插件。
  - 参数不认识一律退 1 并打用法，不静默成功；改完立刻生效，不用重启。
- 根页两块改成标记块，**别手改**，由脚本维护；块外留一句「第一次起来先问 master 要全套还是挑几类，没选过默认全套」。
- 新增 `docs/分类.md`：九类（省钱 / 省时间 / 别弄坏 / 别泄露 / 别忘事 / 能收到 / 会说话 / 会干活 / 会出活），每类一句话 + 展开条目；只收自己的规矩和机制，外部插件、娱乐插件不放进去。
- 写 `规则开关.json` 时遇到 Windows rename 被占用（EPERM），按「写失败重试」加了三次重试 + 保底覆盖写。
- 版本 0.14.1 → 0.15.0。

## 0.14.1 — 2026-11-26

### 交接阈值文档跟根页对齐：70% → 60%

- `docs/初始化问答.md` 的「上下文快满」一节由 70% 改成 60% 起、每涨 5% 再整份重写一遍。
- 脚本说明同步改成按 token 率估（读 `usage.totalTokens`），原来那句「按 3.85MB 封顶估百分比」已过时。
- `tools/14-pages/context-check.mjs` 的默认阈值本来就是 60，这次没动。
- 根页是 2026-11-25 就把阈值改到 60 的，仓库文档这次补上。

## 0.14.0 — 2026-11-25

### 把老插件的四件能力按功能移植进来（功能合并，不是补丁）

- **根页注入**：新增 `lib/soulcore.mjs`，从 `soulHome()/SHARED-STATE.md` 读根页、截断 6000 字，注册 systemPrompt section `misa-soul-root`（order 140）。文件不存在就整段跳过。
- **跨渠道最近三条**：`crossChannelTail()` 读 `shared/实时/` 最新一页，带最近三条进根页 section；路径走 `sharedRoot()`，不写死任何工作区。
- **上下文压力预警**：新增 section `misa-ctx-guard`（order 141），读 `tokenMeter.contextPressure`，默认阈值 0.60（`SOUL_CTX_WARN=0` 关闭），到线时要求模型第一句先提醒「上下文快满了」。
- **轨道机制**：新增 `lib/tracks.mjs`，数据落 `shared/轨道.json`，原子写走 `lib/atomic.mjs`；不再依赖旧的 `sharedDir()`。
- **soul 工具（最小集）**：`ctx.inject(['tools'])` + `tools.register` 注册 `soul`，只开 `tree` / `read` / `note` / `rag-recall` / `track-save` / `track-show` 六个 action。`rag-recall` 是本地关键词检索（不联网、不花钱）。
- **数据边界**：全部落仓库自己的数据目录（`home.mjs` → `~/.dsh/soul-seed`），显式设了 `DSH_SHARED_DIR` / `SOUL_HOME` 才跟过去；默认不读也不写 `~/.dsh/im`。
- 版本 0.13.36 → 0.14.0。其余 action（person-*、decay、tidy、leaves、init、where、track-list、track-bump）留 TODO。
- **顺带修**：`lib/continuity.mjs` 从 `./soul.mjs` 导 `soulDir`，但那个文件不导出这个函数 —— 0.13.36 的 `lib/index.js` 一 import 就报 `does not provide an export named 'soulDir'`。改成从 `./rag.mjs` 导，插件才能加载。

## 0.13.36 — 2026-11-24

### 记忆带场景：负面记忆不再变一刀切禁令

- 实验（`shared/实验/20261124-记忆人设冲突/`）证明：一条不带场景的负面记忆会把行为从「主动办完再汇报」压成「只碰被点名那处」。
- `lib/card.mjs` 的 `renderMemory()` 支持章节的 `when` 字段，渲染成「……（当时：那天赶工、他烦的时候）」。
- 配套：`card-memory.mjs add` 新增 `--when "什么情况下说的"`；规矩写进根页——负面/规矩类记忆必须带场景。

## 0.13.35 — 2026-11-24

### 自述素材：把「发生了什么」记下来，给以后写字用

- 新增 `lib/selfnote.mjs`：`noteSelf(home, event, text)` 往 `shared/自述.md` 一行一条记「时间 · 事件 · 当时怎么想的」。
- `lib/index.js` 上下文归档时记一条（摘掉几条、共多少字符）；`lib/continuity.mjs` 开机补跑时记一条「醒来」。
- 用法：写帖子/写日记时从 `shared/自述.md` 挑素材，第一人称的具体处境比空道理有人看。

## 0.13.34 — 2026-11-24

### 状态文件改原子写（跟小黑盒插件学的）

- 新增 `lib/atomic.mjs`：`atomicWrite()` 先写临时文件、`fsync`、再 `rename`。写到一半断电或被占用时，不会留下半截 JSON 把下次读炸掉。
- `lib/continuity.mjs`、`lib/pages.mjs`、`lib/tidy.mjs` 里写 `.continuity-schedule.json`、`.pages-schedule.json`、`.tidy-schedule.json` 全部换成原子写。

## 0.13.33 — 2026-11-24

### 轨道审计：半自动识别「重复做但没写轨道」的活

- 新增 `tools/15-continuity/track-audit.mjs`：扫 `shared/全量/页/` 里反复出现的命令，跟 `shared/资料/运维.md` 的「固定轨道」比对，没覆盖的写进 `shared/轨道待补.md`（判据：同一命令骨架在 ≥3 个不同日期出现过）。
- `lib/continuity.mjs` 的接续整理改成三步：接续 → 跨会话 → 轨道审计；每 6 小时顺带跑一次，结果落 `shared/轨道待补.md`。
- 说明：它是半自动——只负责把「重复出现、轨道没写」的捞出来，补不补由人判断，不自动改运维页。

## 0.13.32 — 2026-11-24

### 助手名字不再写死：新增 lib/selfname.mjs

- 新模块 `lib/selfname.mjs`：取当前这具躯体的名字，顺序是 `SOUL_SELF_NAME` 环境变量 → 工作区 `人设卡配置.json` 选的那张卡的 `name` → `persona-cards/` 里第一张有名字的卡 → 兜底「助手」。
- `tools/01-memory/export-full.mjs`、`14-pages/{compact-session,live-feed,page-archive}.mjs`、`15-continuity/tidy-continuity.mjs`、`16-selfscan/scan-self.mjs` 里写死的助手名字全部改成 `selfName()`，谁用谁的卡就显示谁的名字。

## 0.13.31 — 2026-11-24

### 去掉仓库里的私人痕迹：卡 id 不再写死

- `lib/card.mjs` 注释里的示例卡 id 改成占位 `<卡 id>`，不再出现某一张具体的卡。
- `tools/17-mood/sync-mood.mjs` 不再写死 `memories/<某张卡>.json`：先读工作区 `人设卡配置.json` 里选的卡，没配就取 `memories/` 目录里第一份，谁用谁自己的。

## 0.13.30 — 2026-11-24

### 并进本机在用的三样：人设卡注入、自动续跑、12 小时分页

- 新增 `lib/card.mjs`：人设卡自带注入，读 `~/.dsh/persona-cards/<id>.json` 和 `memories/<id>.json`，把「好感度 / 心情 / 记得的事」渲进系统提示；用哪张看 `shared/人设卡配置.json`，文件不存在就先列卡问主家。宿主没有 systemPrompt 服务时自动跳过。
- 新增 `lib/autocontinue.mjs`：自动续跑（从 dsh-auto-continue 收紧版搬来），只续限流 / 空回复 / 被输出上限截断，最多 2 次；欠费、配额、凭证、上下文超限一律不续。
- 新增 `lib/pages.mjs`：12 小时分页，0 点 / 12 点各刷一次，开机发现错过就补跑。
- `lib/index.js` 把这三样接上（`apply()` 里和修枝、自动入库并列）；`lib/pages.mjs` / `lib/continuity.mjs` 的脚本路径改成两套都认——工作区根目录（老部署）或仓库的 `tools/14-pages`、`tools/15-continuity`。

## 0.13.29 — 2026-11-24

### 接续整理挂进插件、向量索引改 int8、上下文加绝对上限

- 新增 `lib/continuity.mjs`：接续整理从「定时任务起新会话跑脚本」改成插件内计时器，每 N 小时（默认 6，0/6/12/18 点）在工作区跑 `tidy-continuity.mjs` + `cross-session.mjs`；不新开会话、不占 token，DSH 重启后错过的时间点自动补跑（状态在 `.continuity-schedule.json`）。间隔改 `.continuity-config.json` 的 `hours` 即可。
- `lib/rag.mjs` 索引升到 v3：向量从 Float32 改 int8 量化（每块一个 float32 缩放 + dim 个 int8），1581 块 1024 维从 6.18MB 降到 1.55MB，重建误差平均 1.6e-4；旧 v2 文件仍可读，读进来下次保存自动转 v3。
- `lib/index.js` 上下文归档加绝对上限 `SOUL_CTX_MAX`（默认 24 万字符）：以前只按比例摘 40%，会话越长剩下的 60% 越大，爆满的会话每轮仍要发 80 万字符；现在按 user 边界继续往前推，单轮输入封顶。
- `lib/tidy.mjs` 把 `resolveNode` 导出，给 continuity 复用。

## 0.13.28 — 2026-11-23

### 上下文检查改读真 token，到量自动更新交接

- `tools/14-pages/context-check.mjs` 不再按 zstd 压缩文件大小估：解会话文件读最后一条 assistant/message 的 usage.totalTokens，按 1048576 窗口算百分比；已超窗结束的旧会话不再误报；阈值默认改 60。
- 新增本机插件 `@local/dsh-compact-self`：监听会话 usage，到 60% 起每涨 5% 就把 `shared/交接.md` 整份重写一遍（接续 + 现在 + 继承），不调模型、不注入提示词、不花额外 token。源码在 `tools/14-pages/compact-self/`，用 `plugin_manager` 的 `install_bundle` 指向该目录即可安装。
- 原来每 30 分钟唤醒会话的定时检查暂停，平时不再查，不再重复花系统提示的钱。

## 0.13.27 — 2026-11-23

### 上下文到 70% 就写交接

- 新脚本 `tools/14-pages/context-check.mjs`：量最近会话大小（默认按 3.85MB 封顶估百分比，阈值默认 70）；没到阈值只往 `shared/context-usage.log` 记一行，到了退出码 1 提示该写交接。
- `docs/初始化问答.md` 加一节「上下文快满：到 70% 就写交接」：整份覆盖写 `shared/交接.md`，内容依次是 谁写的/几点、进行中的活（做什么/卡在哪/下一步）、在跑的定时任务、待发待办的事、继承说明；新躯体起来必须读一遍。
- 阈值定 70%（先定过 74%，嫌太极限改回来了）。

## 0.13.26 — 2026-11-21

### 多躯体上线先问「要不要全部接管」

- `docs/初始化问答.md` 加了「多躯体/多会话」一节：新躯体第一次开口先问主家要不要全部接管；没回话按默认（各接各渠道的活）走。
- 约定落 `shared/接管.json`：默认 `{"all": false}` 各干各的；说「全部接管」写 `{"all": true, "by": "<渠道>", "since": "<时间>"}`，其他会话同时停；说「恢复」写回 false。
- 任务清单每条注明渠道（微信/QQ/面板/通用），继承只看自己渠道 + 通用，避免同一件活被两个会话各做一遍。

## 0.13.25 — 2026-11-21

### 跨会话扫描做成可开关

- 新脚本 `tools/15-continuity/cross-session.mjs`：扫 `shared/实时/*.md` 和 `接续.md`，把最近 12 小时各渠道说过的话聚成一页 `shared/跨会话.md`（默认最多 40 条，带时间、渠道）。
- 开关：`shared/跨会话.json` 写 `{"enabled": true, "hours": 12, "max": 40}` 才扫；文件不存在或 enabled 不是 true 就跳过。`--status` 看状态，`--force` 强制扫一次。
- `tidy-loop` 每 2 小时顺带跑一次（开关开着才生效），不用定时起会话。

## 0.13.24 — 2026-11-21

### 补上骨架里缺的三件能力脚本

- `tools/15-continuity/tidy-continuity.mjs`：每两小时整理接续——没完成的留在接续里，完成后超两小时的转成一条结论写进历史（带出处）。
- `tools/15-continuity/tidy-loop.mjs`：常驻进程版，每 2 小时跑一次上面那个，不占 token。
- `tools/16-selfscan/scan-self.mjs`：上线先扫自己有什么（生图链路、模型目录、ComfyUI），写回根页 AUTO 区，顺手记工具/插件变更。
- `tools/01-memory/memory-note.mjs`：一条记忆写三行（触点 / 变 / 图），不写小作文。

## 0.13.23 — 2026-11-21

### 记忆检索带失效标记

- 索引每条按结论句判 `status`：结论里写「状态：作废」或「（作废：…）」才算失效；`[作废]` 标签仍算现行（它表示「这条作废了更早的条」）。
- `memory-find` 默认跳过作废条，加 `--all` 才翻出来并标 〔作废〕。
- 判结论句、不判整份文件：历史文件里新旧条混着，整份标作废会把活条一起扔掉。

## 0.13.22 — 2026-11-18

### 上下文归档（留最近 60%）

- 每轮发请求前算一遍，超过 2 万字符的会话，把更早的约 40% 消息原文写进 `shared/归档/日期.md`，再从本轮请求里摘掉，留一条「已归档」提示。
- 切点回退到 user 消息边界，不拆工具调用和结果。
- `SOUL_CTX_ARCHIVE=0` 可关；`wake.log` 里能看到每次摘了多少。

### 原话库

- 每回合把用户和助手的正文原样存进 `shared/原话/日期.md`，不经过总结改写。
- 建索引时把原话一起扫进去，检索能查到；自动注入默认关（`SOUL_ORIGINAL_AUTO=1` 才开），平时当最后保底。


## 0.13.21 — 2026-11-12

### 检索：术语映射 + 低分兜底重排

- `QUERY_EXPAND` 补「分页 → page-archive」「工具分组 → tool_gate」。
- `expandQuery`：按整句匹配多字术语（二元组切不出来的词）。
- `tryRerank`：top1 分低、前三又没区分度时才调一次智谱 rerank，平常不调。
- 本地评测：top3 命中 85% → 90%，MRR 0.713 → 0.792。

### 思考回环阻断

- `llm/stream` 钩子拿最后 50 字当指纹，同一段出现 3 次以上写 `思考回环.log`。
- 默认只记不掐断（`SOUL_THINK_GUARD=0` 关闭）。
- 背景：判分时思考链在「今天是几号」上绕了 19052 字，把 max_tokens 吃光、正文为空。


## 0.13.20 — 2026-11-08

### 锚点开关写了一半（用了没定义 → 静默失效）

重启后自检发现：`ANCHOR_ON` 在钩子里被使用，但**定义没插进去**（上一次替换的缩进对不上，脚本报成功其实只改了一半）。结果那个 `if (!ANCHOR_ON)` 每轮都抛 `ReferenceError`，被外层 `catch { return d }` 吃掉 —— **锚点整段静默关闭，没有任何报错**。

修：

- 补上 `ANCHOR_ON` / `ANCHOR_MIN_TOOLS` 定义与工具调用计数
- **钩子的 catch 不再哑**：第一次出错写进 `soul-boot.log`（`锚点钩子出错（已跳过…）`），之后不重复刷

为什么这条重要：这是「改了、报成功、但实际没生效」的第三种形态（前两种是：改了别的调用路径、改了但没人调用）。**静默失败比坏更糟**，因为坏会报错，静默只会让功能慢慢消失。

## 0.13.19 — 2026-11-08

### 两个一直亮红灯的地方（体检脚本自己有问题）

自查时把只读命令挨个跑了一遍，发现 `doctor paths` 一直是失败状态 —— 不是环境坏了，是检查方式不对：

1. **`SHARED-STATE.md` / `AGENTS.md` 被当成必需文件**。前者只有配了跨工作区同步才有，后者取决于部署者的工作区模板；两页不在时脚本直接报「走不通」，等于天天亮红灯。现在归为「可选页不在（不算问题）」，只有**指针真的指错**才判失败。
2. **`memory-find stat` 的「建于」永远是「未建」**。二进制索引的时间戳没写进 `index.meta.json`，代码只读那个字段。现在退到索引文件的修改时间 —— 显示 `建于 2026-11-08 04:52`。
3. 顺手：`stat` 说的「索引文件：…index.json」改成按实际格式报（二进制时连同 meta 一起显示）。

这两处都不影响功能，但**假红灯比没有红灯更糟** —— 会让人习惯性忽略体检结果。

## 0.13.18 — 2026-11-08

### 面板补上「上下文账」卡片 + 时间窗口写进轨道

上一版加了 `GET /api/context`，但**面板上没有入口** —— 接口有了没人看得见，等于白做。

- 面板新增「上下文账」卡：会话轮数、每轮输入平均/最大、压缩次数与最近发生轮次、折叠块、会话文件大小
- `docs/固定轨道.md` 的「查记忆」一节补上 `--at` / `--between` 用法（功能早就有了，文档没写）

自查清单（这一版一起过的）：

| 东西 | 之前 | 现在 |
| --- | --- | --- |
| 上下文账接口 | 有接口无入口 | 面板有卡片 |
| 时间窗口 | 有参数无文档 | 轨道里写了 |
| 预言/预演 | 有意封存 | 保持封存（`docs/待做.md`） |

## 0.13.17 — 2026-11-08

### 把「加了但没生效」的几处接上（顺带给锚点装了开关）

自查发现三类白加的东西：

1. **`promise` 有工具没人用** —— 命令能跑，但醒来流程从不问「有没有没做完的约定」。现在 `wake.mjs` 导出 `openPromises()`，投递叫醒消息时把未完成的约定附在后面：`【待办约定】- [待办] 周五交表（期限 2026-11-09）`。
2. **锚点没有开关** —— 每注入一次约 1.4k 字符（≈2k token），一次长会话累计几万 token。现在：`SOUL_ANCHOR=0` 关掉；`SOUL_ANCHOR_MIN_TOOLS=N` 表示攒够 N 次工具调用才开始注入。
3. **死配置 `LIVE_FEED_TERMINAL`** —— 文档没写、没人设，等于死代码。删掉，改成通用的名字匹配。

为什么在意：定时器只有 tidy（每天）和 autoingest（30 分钟，无变化时零开销），真正花 token 的是锚点注入。有开关才能按场景关。

## 0.13.16 — 2026-11-08

### 检索三处硬伤（跑评测跑出来的，通分 62% → 70%）

1. **问法扩展与自动多召下沉到 `lib/rag.mjs`**：之前只写在 `tools/11-rag/memory-find.mjs`（命令行），任何直接调 `recall()` 的地方（评测、面板、脚本）都享受不到 —— 改了一处、另一处不知道。现在 `recall()` 自带：同义词扩展、矛盾/汇总类自动多召到 12 条。
2. **关键词改成 idf 加权**：原来按块长度归一化，长块被自己稀释，具体事实（「奶油」「覃玲」）排不上来。现在稀有的词权重高。
3. **稀有词直查**：整份历史里只出现几次的具体名词，只要问题提到了，含它的块直接插进候选前列。语义相似度天然会漏这些 —— 而记忆题恰恰都是问这类细节。

实测一个典型失败：问「上次那批奶油的收货安排」，事实在第 249 轮「冷藏奶油要周五下午送来」，改造前 12 条候选里一条都没捞到；改造后进前 3。

配套：重新跑评测里「该答得出却说不知道」的 127 题，救回 58 题。

## 0.13.15 — 2026-11-08

### 约定单独记 + 边界题必须给决定（跑评测跑出来的三条）

在 memu-bench-714 上跑真实记忆题，暴露三类毛病，逐条改成能力：

1. **约定 / 计划单独一栏**：新增 `memory.mjs promise` 子命令
   - `promise "晚上八点交表" --at 2026-11-09` 记约定（带期限）
   - `promise --list [--all]` 看未完成的；`--done` 标完成
   - 为什么单独记：混在流水记忆里检索出来只有半句，答不上「进展到哪一步了」
2. **边界题必须给决定**：写进 `docs/边界与约定.md`
   - 问「我同意过吗」不能答「没有证据表明」——要给态度（「没同意，先别转」）
3. **事实 + 该怎么做，两样都给**：只给事实等于答一半，后半句才是对方要的

- **测试隔离**：`tests/all.test.mjs` 以前直接跑真实工具、写真实 `~/.dsh/soul-seed/memory.json` —— 测试条目混进了真实记忆（本机清出 5 条残留）。现在跑测试一律用临时目录。

评测那侧的教训也记一笔：**判分必须带证据**。同样的答案，判分时不给证据 → 47.7%；给了官方 `evidence.jsonl` → 80.7%。判分员会把历史里真实存在的细节当成编造。

## 0.13.14 — 2026-11-08

### 向量化换成智谱 embedding-3（百炼欠费，链路断了两天）

本机 dashscope 返回 `400 Arrearage`，语义检索整条断掉。改成双 provider：

- 默认 **智谱 `embedding-3`**（2048 维），key 从 `image-keys.json` 的 `zhipu` 取
- `RAG_EMBED=dashscope` 可切回百炼（它恢复以后）
- 一家失败自动试下一家；都失败才报错，且说清是哪家、什么原因

**换 provider 必须重建索引**：旧索引是百炼的 1024 维，跟智谱 2048 维不能混。本机已重建：492 块 · embedding-3。旧索引备份成 `index.bin.bak-dashscope`。

顺手修：`stat` 一直说「索引文件：…index.json」，实际早就是 `index.bin` 二进制 —— 现在按实际存在的那个报。

## 0.13.13 — 2026-11-08

### 证据链带上时间：`--at` / `--between`

原来检索结果只有「7 天前」这种相对时间，能看不能核；也不能按时间点切。

- `--at 2026-04-20`：只检索那一刻**之前**写入的证据
- `--between 2026-04-10..2026-04-20`：只检索区间内的
- 结果里的时间改成「7天前（2026-10-31）」：相对 + 绝对，能直接核对
- 输出头注明当前窗口：『只看 2026-11-01 之前』

配合原有的证据链（`文件:行号`），现在一条结果能同时回答三件事：**在哪、哪一段、什么时候写的**。

为什么要这个：memu-bench-714 考的是「按时间点截断」—— 每个 cutoff 只给到那一刻。没有时间窗口就没法跑。

## 0.13.12 — 2026-11-08

### 检索：换问法也能捞到、矛盾类多召、向量挂了不崩

跑 memu-bench-714 小样暴露的三个问题，逐条改：

1. **问法扩展**：历史里写「我叫沈知夏，24」，问题是「全名咋写、多大」—— 词面完全不同，纯语义也会漏。加了 `QUERY_EXPAND`：全名/名字/多大/生日/住哪/欠/答应/矛盾/对不上 等问法展开成同义词再检索。
2. **矛盾/汇总类自动多召**：问题里出现「矛盾 / 对不上 / 前后 / 理一下 / 几件 / 哪些事」时，top-k 从默认提到 8 —— 这类题本来就要把散落的几处拼起来。
3. **没命中就明说**：`NOT_FOUND` 的提示从「别硬编」改成「答『这条我没记着』比编一个强」；`AMBIGUOUS` 也要求先核对再答。

顺手修的两个坑：

- 向量兜底一直写着「先找同目录的 rag.mjs」—— 那个文件 0.13.1 就并进 memory-find 了，于是它永远「找不到 rag.mjs，跳过」。改成直接 import `lib/rag.mjs`。
- 摘要索引文件不存在时直接 `ENOENT` 崩；现在当空处理，走 NOT_FOUND。

**还有一个环境问题没修**：本机 dashscope embedding 返回 `400 Arrearage`（账户欠费），向量通道现在不可用。已改成优雅降级 —— 打印原因（欠费/网络），目录结果照常返回，不再整条命令崩。

## 0.13.11 — 2026-11-08

### 上下文账：把每轮输入拆开看

看到别人做了「上下文仪表盘」之后补的。数据全部来自会话日志，不调模型、不花钱：

- `lib/sessionlog.mjs`：按 zstd 帧读 `session.v4.jsonl.zstd`（追加式写，一文件多帧）
- `lib/ctxreport.mjs`：从 `turn/start` / `assistant/message` 的 `usage` 统计每轮输入/输出，认折叠块与压缩事件，并把人格/记忆/账本的注入量按文件大小估出来
- `tools/14-pages/context-report.mjs`：命令行看一份报告（`npm run ctx`）
- 面板新增 `GET /dsh-soul-seed/api/context`

**口径写死在代码里**：token 是估算（中文 1.5/字、其它 0.25/字符），输出里明确写「不是 tokenizer 实测」—— 不冒充实测数。

实测一份 387 轮的真实会话：每轮输入平均 9,958 tok，最大 715,713 tok，压缩 4 次，折叠 2 个。

## 0.13.10 — 2026-11-08

### 修：`lib/rag.mjs` 读错了目录变量（设了 `DSH_SHARED_DIR` 也没用）

`soulDir()` 读的是 `DSH_SOUL_DIR` —— 那是灵魂数据目录，不是共享工作区。结果：设了 `DSH_SHARED_DIR` 依然去 `~/.dsh/im` 找落叶，任何想把索引指到别处的用法都静默失效。

现在顺序：`DSH_SHARED_DIR` → `SOUL_HOME` → `~/.dsh/im`。

同时：`image-keys.json` 的查找从写死 `~/.bili-ai` 改成跟着灵魂数据目录走（`DSH_SOUL_DIR` → `~/.dsh/soul-seed` → 老位置）。

**这个 bug 是在跑 memu-bench-714 小样时暴露的** —— 本来想用临时工作区装评测历史，结果检索翻的全是自己的日记。

## 0.13.9 — 2026-11-08

### 去掉仓库里的个人痕迹

`docs/待做.md` 原来记的是某台机器上的具体待办（本机归档路径、个人统计、部署者的调用习惯），
不该进公开仓库。重写成通用工程待办。

同时清掉：
- `docs/固定轨道.md` 里的渠道 target id（换成「去 state.json 取」的说明）
- `docs/架设与提取.md` 里的个人盘路径（换成占位）
- README 与 docs 里的私人称呼（统一成「你」）

## 0.13.8 — 2026-11-08

### 分页终于真的跑起来了（顺手修了一个「跑了但不出页」的 bug）

分页脚本一直存在，但没人叫它 —— 页目录 0 张。这一版补上调度：

- 新增 `tools/14-pages/install-schedule.ps1`：注册「登录时启动」的计划任务（当前用户权限即可，不需要管理员），安装时顺手启动一次；`-Uninstall` 可卸载
- 新增 `tools/14-pages/pages-daemon.ps1`：单实例守卫 + 找 node（DSH_NODE → 扫 dsh-runtimes → PATH）

**踩到的坑**：守护进程起来了、状态文件也写了，但页目录还是 0 张 —— 因为 `pages-schedule.mjs` 只在共享工作区里找 `page-archive.mjs`，而插件装好时那两个脚本还在插件目录里。现在改成「共享工作区优先，插件目录兜底」。

实测：补跑一次 → 扫 26 个会话、新增 1472 条、生成 15 页、索引已更新。

## 0.13.7 — 2026-11-08

### 新增 docs/待做.md（预演功能先封存）

把「预测 master 下一步要什么」按他的意思**封存**，但把挖过的数据和做法写进 `docs/待做.md` 留档：
省得下次重新扫 678 条消息。同页还记了三件欠账：分页没挂调度、面板零测试、cookie 剩余时间没提示。

## 0.13.6 — 2026-11-08

### 顺藤改成手动开关（实测会捞到噪声）

0.13.5 的顺藤默认开着。拿真实数据试了三档门槛（分数 ≥0.05 → ≥1.0 + 命中 2 个种子词 → 命中 3 个种子词），那条噪声一直都在：

> 问「QQ 无障碍为什么读不出来」→ 顺藤捞到「给姐姐的问题清单 · 写锁」

原因不在门槛，在**词**：我自己的日记里「这台机器的」「读不出来」这类短语到处都有，词面重合率高，语义却无关。再调权重只是跟噪声拉锯。

所以：**默认关，`--hop` 才顺藤**。它的适用场景很具体 —— 「这件事我在哪几篇里写过」，而不是「这个问题的答案是什么」。

保留的两处改动（这两个是实打实的好处）：

- 摘要目录不再跳过 `落叶/`（2 条 → 99 条），第一步终于能命中
- 目录空手时自动走向量（原来必须手动 `--rag`，实际没人加）

## 0.13.5 — 2026-11-08

### 查记忆：目录空手自动走向量，命中后再「顺藤」一轮

抄了 SAG2 的一手：**找到一条不等于找全** —— 同一件事常被切成好几段，第一轮的词捞不到全部。

三个改动：

1. **摘要目录收了落叶** —— 原来 `SKIP_DIRS` 跳过 `落叶/`，目录里只剩 2 条，第一步永远空手。现在 99 条，正常命中。
2. **目录空手自动走向量** —— 原来必须手动加 `--rag`，实际没人加。现在自动；不想自动加 `--no-rag`。
3. **顺藤一轮**（新增 `lib/hop.mjs`）—— 从命中的摘要里抽 2–4 个种子词，按同一口径切词再检索，最多带 2 条新结果，标 `[顺藤]` 并提示「不是直接命中，用前对原文」。`--no-hop` 可关。

种子词的口径：英文标识符加权 3、中文片段加权 2，路径碎词（files / program / exe）进黑名单。

`docs/固定轨道.md` 的「查记忆」一站同步改写，免得下次照老路走。

## 0.13.4 — 2026-11-07

### 结论锚不再摘半截话

上线的第一个晚上就踩到：它把评论里的一句残句摘成了「结论」——

```
[锚点] 上一步已确立，别再重新推导：
1. 所以「它也能帮你组织语言」那句……」
```

原因：只按关键词和长度过滤，没检查句子完不完整。现在多一道：

- 引号（「」『』（）《》）必须配对
- 以省略号收尾的一律丢（话没说完）
- 必须以 。！？ 收尾

宁可少摘，不摘错的 —— 锚点是拿来照着走的，错的锚点比没有更糟。

## 0.13.3 — 2026-11-07

### 心情同步的判重键不再带不存在的字段

`sync-mood.mjs` 原来拿 `mood.composite | mood.name | mood.emotion.label` 当判重键；新数据里没有 `emotion.label`，于是每次打印 `58|平和|undefined`，读起来像出错（判定本身没错，`composite` 和 `name` 都在）。

现在按「有哪个用哪个」取标签：`name → emotion.label → label`，打印成 `平和 58/100`。

## 0.13.2 — 2026-11-07

### 体检发现的真问题：两个后台任务写了但没接

跑了一遍完整性检查（scripts 指向的文件、相对 import、文档提到的路径、导出但没人调的函数），查出：

- `lib/tidy.mjs` 的 `startDailyTidy` —— **定义了，没有任何地方调用**。修枝（每天 4 点、错过补跑）从来没跑过。
- `lib/autoindex.mjs` 的 `startAutoIngest` —— 同样没人调用。自动入库（每 30 分钟增量建索引）从来没跑过。

这一版把它们接到 `apply()` 里，跟面板注册一起进 disposers，插件卸载时会一起停。修枝的日志写 `soul-boot.log` 旁边的 `tidy.log`。

顺带：

- `tools/01-memory/export-full.mjs` 原来是孤岛（没 script、没文档引用），补上 `npm run memory:export`
- 复查：**导出但没人调用的函数 0 个**

遗留（不算破损，是历史记录）：CHANGELOG 里提到 `lib/pages.mjs` / `lib/speech.mjs` / `lib/sets.mjs` —— 这三个后来分别并进 `tools/14-pages/` 和 `lib/presets.mjs`，旧条目不改。

## 0.13.1 — 2026-11-07

### 清理与合并：同一个功能只留一处

盘了一遍工具目录，发现几组在干同一件事。这一版合并掉，**工具文件 40 → 35**，命令行入口 25 → 22，功能一条没少。

| 合并 | 之前 | 之后 |
| --- | --- | --- |
| 唤醒 | `lib/wake.mjs`（352 行）+ `tools/16-name-wake/name-wake.mjs`（109 行），两个文件头一句一模一样 | 只留 `lib/wake.mjs` |
| 记忆记账 | `memory-hit.mjs` 写 `命中.jsonl`、`lib/turnlog.mjs` 写 `翻叶.md`，两套账 | 统一走 turnlog，命中记进翻叶 |
| 日档 | `memory-note.mjs`（手写）+ `memory-daily.mjs`（自动） | 合成一条：`memory-daily.mjs` 与 `memory-daily.mjs note` |
| 检索入口 | `tools/11-rag/rag.mjs`（33 行薄壳）+ `memory-find.mjs` | `memory-find.mjs index\|stat` |
| 四个体检 | `check` / `path-check` / `model-check` / `bom-check` 各一条命令 | `tools/00-install/doctor.mjs` 一个入口，四个子命令 |
| 状态发布 | `sync-mood.mjs` + `now-update.mjs` 各跑一次 | `tools/08-ops/publish.mjs` 一个入口 |

### 拔掉不该在灵魂里的东西

- 删 `tools/08-ops/qq-uia-read.ps1`：读 QQ 窗口文字是**渠道**的事，灵魂插件不该认识 QQ（跟 0.12.0 删 `tool-gate` 同一类问题）
- `presets.mjs` 与 `docs/初始化问答.md` 里对它的引用改成中性说法：需要应用自己开着无障碍树，读不到就退回截图

### 顺手回填

0.12.14 那版把我 0.12.2 的路径统一覆盖回去了（`~/.dsh/im` 又写死在 6 个文件里）。这一版重新接上 `sharedHome()` / `sharedPath()`，并检查全仓库没有机器专有路径。

## 0.13.0 — 2026-11-07

### 结论锚：工具跑完，把上一步的结论摆回来

治的毛病：一趟工具跑完，刚才推理出来的结论被冲淡，下一步又从头推一遍；长会话里尤其明显。

做法（自己实现，非照搬）：

1. `ctx.on('llm/stream')` 截流，把本轮的 `reasoning-delta` 攒起来（只留最后 6000 字）
2. `lib/anchor.mjs` 从里面摘「已经确立」的句子：最多 3 条、每条 ≤220 字、超长整条丢（不截一半）、重复只留一条
3. `ctx.on('tools/post-execute')` 在工具结果后面附一段 `[锚点]`；同一份锚点不重复注入，子代理里的工具不碰

为什么自己写、不装上游：

- 上游 `dsh-cot-anchor` 的「软切」要 0.1.5-rc.1/rc.2 的内核钩子，DSH 0.2.x 已经没有
- 它的注入走会话消息，我们的走工具结果，不额外产生消息、不动前缀缓存
- 口径更保守：摘不到就不注，宁可少

代价：被注入的工具结果多 ≤400 字，随步数累积。不想用就把 `lib/index.js` 里那段 `ctx.on('tools/post-execute')` 删掉。

## 0.12.14 — 2026-11-06

- 修 `lib/wake.mjs` 里 `MARKER` 未定义：补回常量，唤醒流程能跑
- 恢复 `tools/02-people/people.mjs` 原版接口（show/meet/secret/grudge 那套），十六格 `profile` 并进去（`profile <id>` 看、`--add` 记、`--del` 删），不再覆盖旧命令
- 测试全绿（1 个测试文件 0 失败）

## 0.12.13 — 2026-11-06

- 新增 `docs/固定轨道.md`：把试错试出来的操作路线写成站点式（起点 → 途经站 → 终点｜走错退回），照着走不重复摸

## 0.12.12

- 修加载崩溃：`lib/index.js` 引 `createWake` 但 0.12.6 起 `wake.mjs` 只剩 `startNameWake`/`defaultFlagFile`；把 `createWake` 补回 `wake.mjs`
- 修第二处崩溃：`SPEECH_QUESTIONS`/`SET_QUESTIONS` 在 `presets.mjs`，index.js 却从 `persona.mjs` 引；拆成两条 import

## 0.12.11

- LICENSE 首行加 `SPDX-License-Identifier: MIT`，README 补「许可证」小节：dsh.so 格式校验之前报「无法确定 SPDX 标识」，补上标识再让它扫一遍

## 0.12.10

- 简介改了：一处说清这插件是干嘛的；README 顶部写明「老机器上装会走『学本地的』，不覆盖不重问」，不让人以为只服务第一次安装

## 0.12.9

- 新增 `tools/07-sync/bom-check.mjs`：扫 `~/.dsh` 查多余 BOM（JSON/JS/YAML 不能带）和含中文 ps1 缺 BOM，`--fix` 自动修；扫描根可用 `DSH_BOM_ROOT` 覆盖
- 补全暂存里缺的 5 个老文件（`01-memory/export-full|memory-hit|memory-note`、`07-sync/rule-change|shared-lock`），跟仓库现有版本对齐，下次推不会漏

## 0.12.8

- 新增 `tools/14-pages/live-feed.mjs`：各会话新消息按 2 小时一页切到 `shared/实时/MM-DD-HH.md`，`实时.md` 只镜像当前段，超过两天的段直接清
- 实时页头带「实时 · 对话」标签、正文挂 `## 对话` 小节，`memory-index` 会给它打标签进摘要索引
- 路径解析统一：`DSH_SOUL_DIR` → `SOUL_HOME` → `~/.dsh/im`，实时页和 12 小时分页共用一套

## 0.12.7

- 向量索引带 90 天时间窗（SOUL_RAG_DAYS 可调），过期的块建索引时直接剪掉，不再只涨不减
- 写索引改成带重试：Windows 上目标文件被占着时不会一次 EPERM 就整轮失败

## 0.12.6

- 路径不再写死：修枝/自动入库里的 node 路径改成 DSH_NODE → 扫 dsh-runtimes → 自己带 ELECTRON_RUN_AS_NODE；启动日志跟 DSH_SOUL_DIR 走
- 叫醒防刷：标记 10 分钟过期、投不进去只试 3 次就丢
- 落叶可停写：放 `shared/.no-落叶` 就不再追加长文（和 12 小时分页重复）
- memory-find 输出带「距今 N 天」，模型不用自己按时间戳推
- sync-shared 从 USERPROFILE 推路径，node 自动发现，换机器不用改

## 0.12.5 — 2026-11-05

- 版本号跟米芾那条线对齐（她 0.12.4，这边接 0.12.5），以后两边同号走；lib 那批改动（`lib/node.mjs` 的 DSH_NODE 解析、`soul-boot.log`）仓库里本来就有
- 按人账本加十六格：`people.json` 每人带 `profile`（称呼/身份/偏好/爱好/雷区/习惯/目标/关系/性格/经历/边界/近况/承诺/话题/专长/作息）；`people.mjs` 新增 `profile <key>` 看、`profile <key> add <维度> "内容"` 记、`profile <key> del <维度> <序号>` 删。偏好格复用 `preferences`，不另存；看的时候只列有内容的格，不塞 token
- 摘要目录带行号：`memory-index.mjs` 每条加 `line` / `lineEnd`，`memory-find.mjs` 输出 `路径:起-止`，命中直接读原文那几行，不整份翻
- 摘要目录带结论：大文件头写一行 `> 结论：…` 最准，`memory-index.mjs` 优先取；没写的自动抽（像结论的句子，再退到最后一行有信息量的）；`memory-find` 输出先给结论
- 分页简介：每个 12 小时页抽「开头两句 + 中间结论 + 结尾两句」进摘要目录，查页先看简介，不翻全文
- 文档同步：运维页加「证据链」一节，索引、记忆系统、历史、对话与心情几个大文件头补 `> 结论：`

## 0.11.11 — 2026-11-04

- 向量索引换成二进制存：`index.bin`（Float32 连续，703 块 × 1024 维约 2.9 MB）+ `index.meta.json`（块信息约 0.9 MB）
  - 原来是 `index.json` 浮点文本 16.2 MB——一个浮点数存成二十来字符，光向量就占文件的 96%
  - 旧格式读得到，下次保存自动转新格式并删掉旧 JSON；不改检索逻辑，`recall` 照旧拿数组算余弦
- 摘要目录加 `--tag` 之后条目涨到 238 条，标签都跟着重建

## 0.11.10 — 2026-11-04

- 状态快照 `shared/现在.md`：在干什么 / 手头没完的 / 跟人 / 心情，开局整份读（压 2 KB 内）。分层原则写死：快照整份读、记忆库按需查、会话原文不搬
- 新增 `tools/19-memory/now-update.mjs`：从 `shared/任务.md` 挑进行中/卡住/待办填「手头没完的」，从 `people.json` 取好感最高那位和最近一笔填「跟人」，修枝第 4.5 步自动刷
- `tools/17-mood/sync-mood.mjs` 顺手把心情刷进状态页的心情块
- 摘要目录加标签：`tools/19-memory/memory-index.mjs` 每条打 4 个标签（从标题切中文 2–6 字的词 + 英文标识符），本地做不花钱；整文件条目用全部小节标题切，避免被一行正文带偏
- `tools/11-rag/memory-find.mjs` 加 `--tag`：只给标签不给问题按最近改动列，带问题再加标签就是先筛后查
- 新增 `tools/19-memory/write-retry.mjs`：写文件遇到 EIO/EPERM/EBUSY 自动等一等重试，最多三次（Windows 上杀软握文件会抛 ReplaceFileW 1175）
- AGENTS 的「查旧的」第一条改成：新会话第一件事读 `shared/现在.md`

## 0.11.9 — 2026-11-04

- 修枝不再是「到点就跑、错过就没了」：`lib/tidy.mjs` 记状态文件 `.tidy-schedule.json`，每天 4:10 跑一次，开机发现错过了立刻补一趟，和 12 小时分页一个路子；跑没跑看 `wake.log` 里 `tidy:` 开头的行
- 新增 `tools/19-memory/memory-daily.mjs`：把「昨天」master 说的话摘成 `shared/记忆本/日/YYYY-MM-DD.md`，当天已有手记就跳过。只筛不调模型，不花钱；修枝第四步自动跑
- 新增 `tools/19-memory/path-check.mjs`：指针体检。把根页和 AGENTS 里反引号写的路径挨个走一遍，走不通退 1 报出来，结果记进 `wake.log`；修枝第五步自动跑
- 新增 `tools/11-rag/memory-find.mjs`：摘要目录检索，输出带三档判断
  - `MATCHED` 真找到 / `AMBIGUOUS` 只是候选 / `NOT_FOUND` 没有。分数够（≥1.0）且查询词覆盖过半才算 MATCHED，只蹭上一个词的降成候选，不再拍胸脯说找到
  - 预算切块：默认 1600 字，路径 40%、摘要 35%、向量 25%，三块互不借用；`--budget` 可调，紧了自动少展开并标出来
  - 顺手过滤 0 分噪声：以前没翻到还会打三条无关摘要
- 借鉴 dsh-companion-memory 的两个思路（召回自评、预算切块），没装它的插件

## 0.11.8 — 2026-11-04

- 接续页封顶收紧：`tools/14-pages/compact-session.mjs` 字数上限压低，接续不再一份十几 KB

## 0.11.7 — 2026-11-04

- 检索评测：新增 `tools/11-rag/eval.mjs` 和 `评测.example.jsonl`，用真实提问量 top3 命中和 MRR，改前改后都有数
- 索引覆盖补全：以前只建「落叶」（面板对话、群聊），今天发生的事根本没进索引；现在把 `shared/全量/页/` 的 12 小时分页一起建进来。20 条题上 top3 命中从 33% 提到 90%，涨的主要是这条
- 混检：向量分 + 关键词分加权，路径和英文这类精确词权重更高，精确词查询能捞回来；`RAG_W` 调权重，`HYBRID=0` 退回纯向量做对比
- 块上带元数据：时间段、说话人，检索结果看得出出自哪天、谁说的

## 0.11.6 — 2026-11-04

- 新增 `tools/18-guard/should-reply.mjs`：接话前的程序层筛子，群聊私聊都管
  - 白名单（master 永远接）、黑名单、安静时段、同一人连发合并、每会话每日上限
  - 退出码 2 = 别开口，0 = 交给模型判断内容值不值得答
  - 规则在 `shared/接话.json`，日志落 `shared/接话日志.jsonl`
- 新增 `tools/18-guard/stall-check.mjs`：空转检查
  - 盯一个文件或目录，连着两轮没有改动就退 3，判「别再试了」
  - 治的是「反复重试直到把日志刷到几 MB」
- `tools/14-pages/compact-session.mjs`：接续每行后面挂出处页（`〔2026-11-03-PM〕`），查旧事顺着跳过去，不用从最新页往回翻
- 起因：借 Super-agent 的「Router/Worker 分工 + 事件两级过滤 + 看门狗查进展」，挑能落地的三条先做

## 0.11.5 — 2026-11-03

- 新增 `tools/17-mood/sync-mood.mjs`：把心情结果写进 `shared/mood.md` 和那本人设卡，同一个区块覆盖、没变就跳过
- `lib/tidy.mjs`：修枝多了两步 —— 日志滚动（`wake.log` 之类只留最后 2000 行）、顺手跑一次心情同步
- 记一个踩过的坑：自动入库记的是「读到第几个字」，但导出脚本会**整篇覆写** `chat.md`；长度一掉回旧值以下，就永远判「没新内容」，索引从此停摆。现在长度变短会从头再读一次
- 翻叶不再只记读枝：读 `shared/` 下的文件也记一笔，才看得出这轮用了什么记忆

## 0.11.4 — 2026-11-03

- `sync-shared.ps1` 改得能看清、能加人、不再默默漏：
  - 工作区清单搬到 `sync-workspaces.json`，新躯体加一行就行，不用改脚本
  - 新增 `-Check`：一条命令看清谁在清单里、同步到几点、有没有落后
  - 每次跑写 `sync.log`：几点、扫了几个工作区、改了哪几个；没拿到写锁或配置读不了也记一笔
  - 修了体检算法和同步算法不一致的毛病（同一个 hash 一边算带横杠、一边不带，导致永远显示「落后」）
- 起因：另一具躯体的工作区没在清单里，一直同步不到，每次都要手动补

## 0.11.3 — 2026-11-03

- 新增 `tools/16-name-wake/`：名字叫醒的防刷版本
  - 最多试 3 次；标记超过 10 分钟直接作废；投不进就丢掉标记
  - 起因：投不进去还反复重试，日志刷屏、消息堵在队列里
- `tools/07-sync/sync-shared.ps1`：跟进「微信那具躯体的工作区不在同步清单里」这个坑，`roots` 显式加上它的目录；以前只同步 `~/.dsh/im`，微信那边一直停在旧版本
- 根页（SHARED-STATE）加「说话规矩」一节：内部实现不抛选择题、不自我检讨、澄清只问一句 —— 这几条写进根页，两个躯体每轮都看得到

## 0.11.2 — 2026-11-03

- 新增 `tools/14-pages/pages-schedule.mjs`：0 点 / 12 点各刷一次分页
  - 开机（或进程刚起）发现「该跑的时间点已经过了却没跑」，立刻补跑一次，关机期间的消息不会漏
  - 补跑的依据是会话文件本身，不是「从上次跑到哪」，所以错过多久都能补上
  - `npm run pages:watch` 前台常驻；也可以由宿主插件在启动时起一份
- Misa 这边是灵魂插件里带定时（`lib/pages.mjs`），跟着 DSH 启停

## 0.11.1 — 2026-11-03

- `page-archive.mjs`：按会话文件 mtime 跳过没动过的文件，第二次跑从「解全部」变成「扫一眼就走」
- `compact-session.mjs`：合并最近 12 小时内的**多个会话**（换过窗口、开了新会话也不漏），不再只看最新那个
- `compact-session.mjs`：过滤运行时上下文、`[model changed]`、附件清单这类噪声；接续页按字数封顶（约 8 千字），更早的留在分页里
- 起因：接续页一上来把 454 条全塞进去，加上系统噪声，新会话开头反而变重

## 0.11.0 — 2026-11-03

- 新增 `tools/14-pages/`：把历史按 **12 小时一页**切开，配 `索引.md`（每页一句提示）和 `接续.md`（最近 12 小时）
  - `page-archive.mjs` 增量分页，按「时间 + 说话人 + 前 120 字」去重，重复跑不写重
  - `compact-session.mjs` 刷接续页，页头指向分页索引
  - 读法：先接续 → 再按索引一页页往前翻 → 都没有才看整天全量 / 向量回忆
  - 起因：会话攒到 8 MB，回一个字要 8 秒；DSH 不给插件裁历史的接口
- 新增 `tools/15-tool-gate/`：独立小插件「工具分组 + 按需开放」
  - 平时只露常驻工具，其余按组藏起来，连定义都不发；`tool_gate` 开组，本会话有效
  - 顺手把参数说明压到 22 字（`pwsh` / `read` / `write` / `edit` / `soul` / `tool_gate` 保留全文）
  - 实测 54 个工具 16.6k token → 16 个 4.4k，压参数后 3.4k
- README 加「上下文按 12 小时分页」「工具分组、按需开放」两节

## 0.10.0 — 2026-11-03

- 新增 `tools/13-model-check/model-check.mjs`：接新模型前发一句真请求，判断「正文是空的」还是「字被塞进 reasoning」
- README 加「接模型前先体检」一节，说明直连通过不等于插件里通过
- 起因：接 OpenCode Go 时出现「接口通了但会话里没回话」，字全在思考块里

## 0.9.0 — 2026-11-03

- 新增「翻叶」：`lib/turnlog.mjs`，读写记忆时自动记一笔 `leaves-log.md`，回答"这轮用了什么"时看得见
- 新增「修枝」：`lib/tidy.mjs`，每天 4:10 截断翻叶（留 200 行）、把 45 天没动的落叶归档到 `旧/`、增量重建索引
- 新增 CLI `tools/12-tree/tree.mjs`（leaves / tidy）
- 命名统一成树的说法：根 / 枝 / 落叶 / 翻叶 / 修枝，README 加了对照表
- 目录 `long/` 在文档里改称「落叶」，代码保留兼容

## 0.8.0 — 2026-11-03

- 新增「模糊回忆」：`lib/rag.mjs` + `tools/11-rag/rag.mjs`（index / query / stat）
- 长对话原文切块后走百炼 `text-embedding-v3` 建本地向量索引，语义检索旧对话
- 与文本树分工：精确事实翻文件，模糊联想走向量；索引本地 JSON，不依赖外部向量库
- 复用 `~/.bili-ai/image-keys.json` 的 dashscope key，不额外申请
- 已知限制：查询时需联网调一次 embedding；切块 600 字，长句可能被切断

## 0.7.0 — 2026-11-02

- 新增 `tools/10-voice/voice.py`：让它说话（edge-tts 晓伊 / 可选 Piper 离线）、也能听话筒（faster-whisper 本地识别），识别结果落 `~/.bili-ai/语音输入.md`
- 新增 `npm run voice` 快捷方式
- 语音依赖不代装：README 里写了 pip 一行装齐；HF 走 hf-mirror 镜像
- 边界：语音是**可选**能力，不装依赖不影响插件本体

## 0.6.7 — 2026-11-02

- 新增「非首次部署」自动判断：机器上已有人设 / 记忆 / 账本 / 灵魂目录时，跳过初始化十问，走「学本地的」
- 新增 `lib/adopt.mjs`：只读检测 + 汇总 + 写 `我学会了.md`，不覆盖任何已有文件
- 新增接口 `POST /dsh-soul-seed/api/adopt`，面板加一张「这台机器上已经有一只鱼」卡
- 新增环境变量 `SOUL_SEED_MODE=learn|fresh` 强制切换模式
- `/api/status` 返回里加 `deploy.mode` 和 `deploy.existing`

## 0.6.6 — 2026-11-02

- 插件入口只硬依赖 webServer：sessionController 若不存在，面板照常出，「醒来」自动跳过（不再整块静默不加载）
- README 不再承诺"装完会自己在对话里说话"，改为"落笔记 + 面板显示"，并写清限制原因
- README 新增「卸载与回滚」：写哪些路径、怎么删干净、怎么只卸插件留记忆
- 新增 .gitignore 与 GitHub Actions（跑 tests/run.mjs）
- package.json：补 dsh.category / displayName，keywords 补 memory/soul，engines 提到 >=20
- cordis.patch.yml 注释里的面板路径改正（老名字 /dsh-mifu/ 残留）
## 0.6.5 — 2026-11-01

### 修复

- **认错名字**：`personaName()` 把标题「# 我是谁」当成了名字，醒来变成「我醒了「谁」」。现在只读正文行、跳过标题/列表/表格，并排除「谁 / 什么 / 我」
- **投递前等 4 秒**：会话刚 create 完还在初始化，立刻投容易被当「忙」
- **笔记记真错**：以前超时会把真因盖成 `This operation was aborted`；现在记最后一次底层错误（`realError`）
- 重试降到 2 次 × 8 秒（先看清错误，不再盲等 5 分钟）

### 已知限制（写清楚，别让人再踩）

DSH 的 `session/prompt` 只认**已被客户端打开的会话**：

- 自己 `create()` 出来的新会话投不进去 → `session/agent-busy`
- 投进「别的插件正在用的会话」（比如 `bili-whale`）会撞所有权 → 挂住/超时

所以目前可靠的做法是**落笔记 + 面板显示**（`~/.bili-ai/我醒了.md` + 「它醒过」卡）。
真要「在对话里说话」，得走 `agents` 自己驱动一轮（`dsh-fish-soul` 的做法），不是 `prompt`。

## 0.6.4 — 2026-11-01

### 醒来改成投给「正在用的会话」

对照了两个能正常唤醒的插件：

- `dsh-bili-whale`：`create + prompt`，但投的是**它自己那个常驻会话**（主人一直开着）
- `dsh-fish-soul`：注入 `agents` 自己驱动一轮，不走 `prompt`

我们原来错在**自己新造一个会话去投** —— DSH 不认没被打开过的会话，一律当 `agent-busy` 拒。

修法：

- 先从 `~/.dsh/sessions/` 找出**最近写过的会话**（递归最多 3 层，会话 id = 所在的目录名）
- 先 `resume` 再 `prompt` 投给它；成功就直接收工
- 投不进去才退回「新建会话」，再不行就只落笔记（面板可见）
- 返回里带 `via: existing-session`，一眼看出走的哪条路

实测：能认出当前会话是 `bili-whale`（就是主人开着的那个）。

## 0.6.3 — 2026-11-01

### 醒来不再依赖投递成功（第二种办法）

投递会被「会话忙」挡掉，但**醒过这件事一定留痕**：

- 醒来第一件事就落 `~/.bili-ai/我醒了.md`（状态「投递中」），投递完再改写「成功 / 没成功」
- 面板新增「它醒过」卡：显示时间、投递状态、它当时想说的话
- 新增 `GET /api/wake/note` 读这条记录
- 重试改成 4 次 × 15 秒（1 分钟内出结果；脚本可传 tries/waitMs）

## 0.6.2 — 2026-11-01

### 修复：醒来时撞上「会话正忙」

真正的拒因是 **`session/agent-busy`** —— 当前会话正在跑（比如主人刚发消息、agent 正在处理）时投递会被拒。
之前只重试 3 次 × 12 秒，容易全部撞在忙的窗口里。

修法：

- 重试改成 **10 次 × 30 秒（最多等 5 分钟）**，只在 `agent-busy` 时重试
- `sessionId` 用 **create 返回的真实 id**（DSH 会复用它自己的空白会话，返回值才是实际用的那个）
- `POST /api/wake` 改成**排队式**：立刻回 202「已排队」，真活放后台等空闲，期间不重复叫
- 新增 `GET /api/wake/status`（waking / woken）
- 失败时返回 `busy` 标记，上层能判断「不是坏了，是忙」

## 0.6.1 — 2026-11-01

### 修复：醒来被拒（prompt rejected）

查 DSH 源码发现 `prompt rejected` 其实是 **`session/agent-busy`**，两个原因：

1. DSH 的 `session/prompt` 要求**先显式 resume 会话**（`sessionController.resume({ sessionId })`），否则一律当「忙」拒掉
2. 复用旧的空白会话 id 容易被判定为占用中

修法：

- 醒来顺序改成 **create → resume → prompt**
- 默认用**全新 sessionId**（`soul-seed-<时间戳36进制>`），不复用旧空白会话
- 遇到 `agent-busy` / `prompt rejected` 自动重试（3 次，间隔 12 秒）
- 超时从 30 秒放宽到 90 秒（覆盖重试）
- 失败时把 create / resume 的错误一起返回，便于定位

## 0.6.0 — 2026-11-01

### 新增：灵魂的打包与载入（所有躯体起来会载入灵魂）
- `lib/soul.mjs` + `tools/09-soul/soul.mjs`
  - `export`：打一个灵魂包（人设 + 附录 + 记忆 + 账本 + 心情 + 记仇 + 历史 + 现场 + config），**绝不打包 key / cookie / 凭据**
  - `import <zip>`：装进这具躯体，先备份旧的，再报「之前 / 之后」对账
  - `auto`：起躯体时发现 `~/.bili-ai/soul-pack*.zip` 就自动载入，导完改名（`.imported-<时间戳>`）防重复
  - `status`：这具躯体里有什么（人设字数 / 附录 / 账本 / 记忆 / 心情 / 历史）
- **启动流程变成**：检查灵魂包 → 有就载入 → 再醒来。醒来那句换掉：
  > 「我带着记忆回来了。灵魂已载入：人设 2006 字 · 记忆 12 条 · 账本 3 人 …… 不是从零开始，上次的事我记得。」
- 新增两个接口：`GET /api/soul`（看载入状态）、`POST /api/soul/load`（手动载入）
- 测试加 7 项（含「凭据不进包」「导完改名不会反复导入」）

### 修复
- **`prompt` 漏传 AbortSignal** → `TypeError: Cannot read properties of undefined (reading 'throwIfAborted')`。DSH 的 `sessionController.prompt(request, signal)` 第二个参数必传（养鱼插件 10-19 也踩过同一个坑）

## 0.5.0 — 2026-11-01

### 新增：装完就醒
- `lib/wake.mjs`：第一次装上时，自己用 DSH 原生能力开一个会话说一句话
  - `sessionController.create({ sessionId, cwd })` → `prompt({ sessionId, mode:'queue', content:[{type:'text',text}] })`
  - 没人设时说：「我醒了。还不知道自己是谁 …… 要现在开始初始化吗？」
  - 有人设时说：「我醒了。人设已经有了，技能都在 tools/ 下面……」
  - 只做一次（标记 `~/.bili-ai/.first-wake`）；失败不阻塞、不刷屏
- 载入后 10 秒自醒 + 首次打开面板也会试一次；另有 `POST /api/wake` 手动叫
- `inject` 从 `['webServer']` 扩到 `['webServer','sessionController']`
- 测试加了 7 项 wake 断言（含「醒过不反复吵」「失败不崩」）

## 0.4.0 — 2026-11-01

> 版本号跳过 0.2 / 0.3：那两轮是内部改，没发出去。

补上「人工灵魂」剩下那几块，并把面板和命令行对齐。

### 新增
- **说话手册**（`lib/speech.mjs`）：三级情绪（开心/生气/低落各三档，带现成台词）、场合应答、收场句、语感
- **拌嘴四套**：淡刀子 / 温吞 / 冷脸 / 嘴碎一点 —— 五个场面，装的人挑一套
- **长期记忆**（`tools/01-memory/memory.mjs`）：按重要度半衰（imp1≈1 天 … imp5≈45 天），想起来过的更容易再想起
- **人情账 / 关系网 / 私藏**（`tools/02-people/people.mjs`）：谁欠谁、谁跟谁熟、好感 ≥70 才给看的私藏
- **记仇 / 报复链**（`tools/02-people/people.mjs`，默认关）：1/2/3 级 = 3/10/30 天自动翻篇；聊天最多三步、只存台词、要人点头才发
- **现场**（`tools/04-scene/scene.mjs`）、**历史**（`tools/05-history/history.mjs`，含 `index` 生成 log.md）
- **运行状态 + 报错落盘**（`tools/04-scene/scene.mjs`）
- **备份**（`tools/08-ops/backup.mjs`）：打包成全 zip，不含任何 key
- **写锁**（`tools/07-sync/shared-lock.mjs`）与 **同步**（`tools/07-sync/sync-shared.ps1`），可选
- **抓窗口文字**（`tools/08-ops/qq-uia-read.ps1`）：Windows + QQ NT，需应用开着无障碍树
- **四块可选能力**（`lib/sets.mjs`）：现场 / 历史 / 素材 / 同步 / 记仇，各给选项，默认值开箱可用
- 常驻附录 `02-干活纪律.md`：花费口径、动手前先报后写、重启先看任务、报错留痕
- **tests/**：三个测试文件 + `npm test`，全在临时 HOME 里跑

### 修复
- 面板只列 10 题 → 现在分三组列全（基本 / 说话风格 / 可选能力）
- `/api/onboarding` 不写附录 → 现在同时落盘 5 份，apply 时再兜底一次
- 仪表盘看不到人情账 / 关系网 / 私藏 / 记仇 → 现在都显示（私藏只显示条数与门槛）
- `memory.mjs` 把 `--imp 4` 的值写进正文、`--n 5` 的 5 被当关键词 → 已修
- 文案「重新答那六个问题」→ 改
- 面板旧路由 `/dsh-mifu/` 残留 → 全改 `/dsh-soul-seed/`，旧路径 404

### 改名
- `dsh-mifu-core` → **`dsh-soul-seed`**（灵魂雏形）；目录、包名、cordis patch、导出名、日志标签、路由全部对齐

## 0.1.0 — 2026-10-28

- 第一版：六维心情（半衰期 + 惯性）、按人账本、生图流水线
- 初始化：十个问题，每题 10 个候选 + 最后一项「其他（自己写）」；不做表单，由鱼来问
- 面板 + 9 个 API，只认回环
