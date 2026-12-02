# dsh-tool-gate

工具分组 + 按需开放。平时模型只看得到常驻工具，其余按组藏起来，连定义都不发；用的时候调 `tool_gate` 开一组。

## 配置

改 `~/.dsh/im/tool-groups.json`，改完不用重启（每次组装提示时现读）。

```json
{
  "keep": ["pwsh", "read", "soul", "tool_gate"],
  "groups": { "生图": ["generate_image", "edit_image"] }
}
```

- `keep`：永远可见，不会被任何组藏起来。
- `groups`：组名 → 工具名。组没开就整组藏起来。
- 没写进任何组的工具保持原样，不动它。
- `autoClose`（默认 `true`）：闲置够久自动收回整组；写 `false` 就只手动 close。
- `idleMinutes`（默认 `30`）：距**最后一次使用**超过这么多分钟才收回。
- `idle.keepGroups`：这些组永不自动收回。
- 老配置的 `idle.enabled` / `idle.minutes` 仍兼容，顶层 `autoClose` / `idleMinutes` 优先。

闲置判断不是看会话开始时间：组里任何工具被调用一次就刷新 `lastUsedMs` 并立刻落盘；
本轮或上一轮刚用过、别的会话/子代理刚用过，都不收回。

## 用法

- `tool_gate` 不带参数：看有哪些组、每组几个、开没开。
- `tool_gate({"action":"open","group":"生图"})`：开这一组，本会话一直有效。
- `tool_gate({"action":"close","group":"生图"})`：收回。

## 实现要点

- 藏：挂 `agent.ctx.on('system-prompt/assemble')`，把这一轮的 `assembly.tools` 和 `tool:<name>` 段过滤掉。
- 拦：`agent.ctx.get('tools').guard(...)`，藏着的工具被调用就提示先开组。
- 开：`tool_gate` 往会话的开启集合里加组名，下一轮组装时自然就放出来了。

实测：54 个工具 16.6k token → 16 个 4.4k token，开一组回涨到 22 个。
