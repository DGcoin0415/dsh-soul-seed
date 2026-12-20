# dsh-content-guard

送模型前的最后一道兜底：**凡 content 不是数组的消息，统一包成 `[{ type:'text', text }]`**。

## 为什么有它（2026-12-13）

新版 DSH 的 `@deepseek-ai/dsh-llm-deepseek` 在把消息送模型之前会跑：

```js
message.content.some(block => block.type === 'tool-addition' || block.type === 'tool-removal')
```

只要有一条消息的 `content` 是**字符串**（不是数组），这句就抛
`content.some is not a function` → 平台压缩（compact）整步失败，而且会反复重试、每次白烧 token。

历史里扫不出这种消息（当时 32 个会话全干净），说明它是**运行时临时构造**的。
与其去追是谁塞的，不如在出口统一兜住——以后哪个插件再塞字符串，也一并修好。

## 挂在哪

`agent/pre-step`（waterfall）。

先 `next()` 让别的监听器按自己的意思改（比如 slim-context 的裁剪/折叠），拿到最终 decision 后再检查：

- `decision.kind === 'enter'` 且 `messages` 里有非数组 content → 返回一份规整好的
- 其它形状（`reject` 等）**原样返回**，绝不改它的意思
- `next()` 自己抛错 → 原样抛回，不吞

## 原则

- **已经是数组的，一个字节都不动**（同一对象直接返回），保住前缀缓存
- 全干净时返回**原数组**，零开销
- 任何异常都原样放行，绝不因为本插件把主流程搞断
- 纯本地、确定性、不调模型、不联网

## 日志

`~/.dsh/im/state/content-guard.log`（可用 `CONTENT_GUARD_LOG` 覆盖）。
只有真修了东西才写一行，平时安静。

## 自测

```
node selftest.mjs
```

34 项：字符串/空串/null/数字/对象/循环引用、500 条批量、原对象保持同一引用、
reject 不碰、messages 非数组不动、next 抛错原样抛、payload 缺字段不炸、apply 挂载。

## 安装 / 生效

包已注册进 profile（`package.json` 的 `bundles` + `dependencies` link、`node_modules` 有 junction）。
**要重载 DSH 才生效**（`check-loaded.mjs dsh-content-guard` 可核）。
