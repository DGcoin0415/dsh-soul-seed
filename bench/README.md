# bench —— 评测接入层（2026-12-03 加）

把 soul-seed 接进「记忆系统挑战赛 2.2」评测程序用的适配层。评测方按 `benchmark-2.2/harness/README.md` 实现 `System`（`ingest` / `retrieve`，自然用记忆榜再加 `mark` / `rewind`）；这个目录提供两样东西：

- `memory-server.mjs`：常驻子进程，stdin 一行一条 JSON 命令，按顺序收历史、按题检索出「记忆文本」。
- `bench22_system.py`：`bench22.systems.System` 的适配器，把上面那个子进程包装成评测能用的系统。

## 评测方怎么跑

```bash
# 1. 让 Python 能 import 这个适配器（本文件所在目录加进 PYTHONPATH）
export PYTHONPATH="$PYTHONPATH:$(pwd)/bench"
# 2. 起评测网关（评测方自己的步骤），导出 OPENAI_BASE_URL
export OPENAI_BASE_URL=http://127.0.0.1:18877/v1
# 3. 跑开发集
python -m bench22.runner --release ../dataset --system bench22_system.SoulSeedSystem --split dev --run soul-seed
python -m bench22.natural run --release ../dataset --natural ../dataset/natural --system bench22_system.SoulSeedSystem --split dev --run soul-seed-n
```

## 与评测规则的对应

| 规则 | 本适配层怎么满足 |
|---|---|
| 只通过网关调用模型（规则第 1 条） | 设了 `OPENAI_BASE_URL` 时，`lib/rag.mjs` 的向量/重排**全走网关**（`/embeddings`、`/rerank`），不读、不带任何自带 key；不设则保持本地开发行为 |
| 时间按历史日期（不用真实时钟） | `ingest` 时把 `turn.time` 写进 `SOUL_RAG_NOW`；`lib/rag.mjs` 的 90 天窗口用这个「现在」，历史日期不会被判过期 |
| `ingest` / `retrieve` / `mark` / `rewind` | `bench22_system.py` 全部实现；`retrieve` 只读，返回 `Retrieval(prompt, used_turns)` |

## 检索做法（当前版本）

`memory-server.mjs` 把历史按 4 轮分块，用「问句分词命中 + 时间接近 now 加权 + 数字/专名加权」打分，取前 8 块拼成记忆文本（上限 6000 字）。全部本地计算，不调模型；记忆文本的 token 按 flash 输入价计入 C。

## 冒烟

```bash
node bench/memory-server.mjs <<'EOF'
{"cmd":"reset"}
{"cmd":"ingest","turn":{"turn":1,"time":"2026-09-01T08:00:00+08:00","user":"我下周三去北京","assistant":"好，记下了"}}
{"cmd":"retrieve","question":"我下周三去哪儿？","now":"2026-09-03T00:00:00+08:00","cutoff":1}
EOF

# Python 适配器自检（不依赖 bench22 包）
python bench/bench22_system.py
```

## 已知限制

- 这是「能装上、不联网、能跑」的最小接入层；检索质量还有很大空间（把 soul-seed 的因果链、时间线、折叠摘要接进来会更好）。
- 自然用记忆榜的 `mark` / `rewind` 只按「已喂轮数」截断历史，不恢复索引；评测每次从头喂时不受影响。
- `lib/rag.mjs` 的向量索引仍是本地文件索引；评测容器里是干净检出，第一次检索会走内存块检索，不读旧索引。
