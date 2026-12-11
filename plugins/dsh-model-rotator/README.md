# dsh-model-rotator

多供应商免费额度轮换（2026-12-07）。

## 工具

`model_rotator`

- `status`：看当前默认模型、自动开关、轮换顺序
- `next`：立即切到下一家
- `auto {on}`：开/关「额度不足自动切换」
- `add {provider, model, label?}`：追加一家
- `remove {index}`：按序号删
- `reset`：清空顺序

## 自动切换

打开 `auto` 后，插件监听 `session/event`，事件里出现「额度不足 / 余额不足 / quota / insufficient / 限流 / 429 / 402」这类字样时：

1. 冷却期（默认 30 分钟）内不动，避免连环切；
2. 按顺序找下一家，调内核 `agentDefaultModel.saveSelection()` 切过去；
3. 结果写 `~/.dsh/im/model-rotator.log`，配置里记 lastFrom/lastTo/lastReason。

## 配置

`~/.dsh/im/model-rotator.json`

```json
{
  "enabled": false,
  "order": [{ "provider": "…", "model": "…", "label": "MiniMax" }],
  "cooldownMin": 30
}
```

不存任何凭据，只存顺序和开关。

## 已知边界

- 不主动查各家余额（四个 connect 插件没暴露接口），靠事件里的额度错误触发；
- provider/model id 要按实际填：第一次加载后跑 `model_rotator status` 看当前值，再 `add`。
