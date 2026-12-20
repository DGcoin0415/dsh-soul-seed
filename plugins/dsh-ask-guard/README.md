# dsh-ask-guard

按「最后一条用户消息」的问句类型，每轮往系统提示里注入一条对应的硬要求。
2026-12-13 定：不靠规则页记得住，靠每轮摆在模型眼前。

## 判什么

`lib/classify.mjs` 的 `classifyAsk(text)` 是纯函数，按优先级判：

| 类型 | 命中词 | 注入的话 |
|---|---|---|
| fact | 改了吗 / 改没改 / 有没有 / 完成没 / 做了吗 / 弄了吗 / 生效了没 / 查了吗 … | 先查文件或日志拿到证据，再下结论；没查就说没查。 |
| root | 为什么 / 为啥 / 什么问题 / 什么造成的 / 哪出问题 / 卡在哪 / 病根 / 根源 … | 先跑一条查证命令（扫全片/翻日志/读文件）再开口。 |
| plan | 怎么改 / 怎么弄 / 怎么办 / 咋办 / 怎么做 / 方案 / 怎么处理 … | 先列 ≥3 个候选，写清淘汰谁、为什么。 |

都不中就不注入（不污染每一轮）。

## 怎么接的

- `index.js` 的 `apply(ctx)` 里 `ctx.inject(['systemPrompt'])` 注册一个 section：
  `{ name: 'ask-guard', order: 10250, text: (context) => ... }`。
- **order 必须带数字**：2026-12-13 出过事故——section 缺 order，整份会话被判 corrupt、IM 发不出去。
- `text` 是函数，每轮求值：拿 `context.agent.session.id` → 找 `~/.dsh/sessions/*/session-<id>/session.v4.jsonl*.zstd`
  → 解压 → 倒序找最后一条 `user/message` → `classifyAsk` → 命中就返回 `【本轮先做这个】<那句话>`。
- 缓存按 `sid + mtime + size`：同一份会话文件只解压一次。
- 全程 fail-soft：拿不到会话、解压失败、解析失败，一律返回空串，**不阻断 pre-step**。

## 自测

```
node selftest.mjs
```

11 个用例（plan×2 / root×2 / fact×2 / 空×2 / 三种提示句各一条），全绿才算过。

## 重载

改完要 `fanshen.ps1` 翻身（或等下次重载）才生效；重载前先 `node check-loaded.mjs dsh-ask-guard`。
