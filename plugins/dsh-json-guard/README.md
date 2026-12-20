# dsh-json-guard

会话事件写入的兜底插件（2026-12-12 为修 `session event "system/message" carries non-JSON-serializable data` 而建）。

## 它解决什么

DSH 往会话日志写事件前，会用 `snapshotJsonValue` 做一次「无损 JSON」校验（见 `app.asar` 里的 `snapshotAppend`）。payload 里只要有一样不合格，就直接 `throw`：

```
session event "system/message" carries non-JSON-serializable data
```

界面表现为「本轮运行失败 · 处理失败」，一个回合立刻中止，之后每轮照旧。

会被判不合格的东西：`undefined`、函数、Symbol、`NaN`、`Infinity`、`-0`、`Date`、`Map`、`Set`、
类实例（原型不是 `Object.prototype`）、环引用、任何不可枚举的自有键、非字符串的自有键。

## 它怎么修

把 `Session.prototype.append` 包一层：

1. 先按原样写入，行为完全不变；
2. 只有报出上面那一类错误时才介入：把 payload 归一化成无损 JSON，用归一化后的 payload 重写一次，这一轮就不失败了；
3. 被改动的字段路径写进 `~/.dsh/im/state/json-guard.log`，用来回头找上游谁塞了脏值；
4. 不是这一类错误，原样抛出，绝不吞异常。

归一化规则：`undefined`/函数/symbol → 对象里删键、数组里补 `null`；`NaN`/`Infinity` → `null`；
`-0` → `0`；`Date` → ISO 字符串；`Map` → 对象；`Set` → 数组；类实例按自有可枚举字段摊平；环引用 → `null`。

## 看它干活

```bash
tail -n 20 ~/.dsh/im/state/json-guard.log
```

日志里 `兜底重写 type=... 修正路径=...` 那行就是证据：`type` 是哪个事件，`修正路径` 是哪个字段脏了。

## 自检

```bash
cd ~/.dsh/plugins/dsh-json-guard && node selftest.mjs
```

## 不想要了怎么摘

1. `~/.dsh/profiles/desktop/package.json` 里删掉 `dsh-json-guard` 这一条 bundle 和对应的 `dependencies` 项；
2. 删掉 `~/.dsh/profiles/desktop/node_modules/dsh-json-guard` 这个 junction；
3. 重启 DSH。