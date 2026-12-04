/**
 * dsh-iterate · 出候选包
 *
 * 2026-12-04 master 定：改之前先发他看。所以这里只出「包」，不动代码。
 * 包必须写清六样：改哪个文件、那段代码、为什么改、怎么改、判定标准、自测项 + 风险 + 审批状态。
 */
import fs from 'node:fs'
import path from 'node:path'
import { PACK_DIR, readState, writeState } from './sources.mjs'

function stamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

function safeName(s) {
  return String(s || 'item')
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'item'
}

/** 写一个候选包，返回文件路径 */
export function writePack(item) {
  fs.mkdirSync(PACK_DIR, { recursive: true })
  const file = path.join(PACK_DIR, `${stamp()}-${safeName(item.what)}.md`)
  const body = `# 候选改动：${item.what}

- 来源：${item.source}（${item.priority}）
- 生成：${new Date().toLocaleString('zh-CN', { hour12: false })}
- 原账位置：\`${item.ref}\`
- 状态：**待 master 过目**（2026-12-04 定：改前先发看，点头才动手）

## 1. 为什么改

现状：${item.now || '（账上没写）'}

不这么干会怎样：${item.effect || '（账上没写）'}

## 2. 改哪个文件 / 那段代码

> 动手前先定位，别按印象改。定位步骤：
> \`node check-done.mjs "<关键词>"\` → 在插件目录 grep 关键词 → 读上下文确认再动。

- 目标文件：__待定位__
- 关键函数 / 行号：__待定位__
- 涉及联动：__待确认（全景表：shared/资料/鱼世界插件全景.md）__

## 3. 怎么改

${item.plan || '（账上没写，需要先读代码再定）'}

## 4. 判定标准

- 改完这条毛病不再复现（能说清怎么验）
- 不引入重复实现（grep 过、全景表对过）

## 5. 自测项

- [ ] \`node --check\` 改到的每个文件
- [ ] \`node selftest.mjs\`（主自测）
- [ ] \`node selftest-modules.mjs\`（模块）
- [ ] 跟这条相关的专项（有没有 selftest-*.mjs 对得上）

## 6. 风险

- 改的是运行中的插件 → 不重载不生效，重载由 master 定
- 若改判据/执行器，注意别和别的分支重复执行（先看全景表「重复实现」那节）

---

master 点头后：按 \`shared/资料/改法记录.md\` 里同类改法改；改完回来把这包的「状态」改成已改，并记一条到改法记录。
`
  fs.writeFileSync(file, body)
  const st = readState()
  st.packs = [{ file, what: item.what, at: new Date().toISOString(), status: '待看' }, ...(st.packs || [])].slice(0, 50)
  writeState(st)
  return file
}

/** 一次出前 n 条的包 */
export function writePacks(items, n = 1) {
  return items.slice(0, Math.max(1, Math.min(5, n))).map(writePack)
}
