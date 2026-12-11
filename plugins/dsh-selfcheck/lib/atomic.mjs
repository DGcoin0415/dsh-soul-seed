// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

// 原子写：先写同目录临时文件再 rename，避免写一半断电/崩溃留下半截文件。
// （写法照 dsh-misa-soul/lib/backup.mjs 的 atomicWrite。）
//
// 导出契约（调用方按名字用，改名前先 grep 全目录）：
//   atomicWrite(file, text)      —— 写文本，返回 true
//   writeAtomic(file, text)      —— atomicWrite 的别名（lib/boot.mjs 按这个名引用）
//   atomicWriteJson(file, obj)   —— 序列化对象后原子写（带缩进，末尾换行）
//   appendLine(file, line)       —— 追加一行
//   getUserId()                  —— 稳定的当前用户标识，取不到给兜底值
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function atomicWrite(file, text) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`)
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', flag: 'w' })
    fs.renameSync(tmp, file)
    return true
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/atomic.mjs", e) }
    throw err
  }
}

// 别名：boot.mjs 里 import 的是 writeAtomic。
export const writeAtomic = atomicWrite

export function atomicWriteJson(file, obj) {
  const text = JSON.stringify(obj, null, 2) + '\n'
  return atomicWrite(file, text)
}

let cachedUserId = null

/** 稳定标识：优先系统用户名；取不到依次退环境变量、兜底常量。结果缓存在进程内。 */
export function getUserId() {
  if (cachedUserId) return cachedUserId
  const clean = (v) => {
    if (typeof v !== 'string') return ''
    const s = v.trim()
    if (!s || s.length > 128) return ''
    return s
  }
  let id = ''
  try {
    const info = os.userInfo()
    id = clean(info && info.username)
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/atomic.mjs", e) }
  if (!id) id = clean(process.env.USERNAME)
  if (!id) id = clean(process.env.USER)
  if (!id) id = clean(process.env.LOGNAME)
  if (!id) id = 'unknown-user'
  cachedUserId = id
  return cachedUserId
}

export function appendLine(file, line) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.appendFileSync(file, line.endsWith('\n') ? line : line + '\n', 'utf8')
}
