/**
 * 鱼世界 · 成功流程库（2026-12-10 master 定：成功的流程都存成轨道，省得每次试错）
 *
 * 为什么要它：今天是靠一次次试错才摸出「先换衣服再出门」「上班先插电」这些，
 * 试错本身要发命令、要等回执、还会记格式错误（攒到 30 次停号）。
 * 把**真跑通过**的流程按名字存下来，下次同一件事直接照着发。
 *
 * 只存「回执证实过」的：status='verified' 才代表真跑通过；
 * 没跑通的写 'todo'，跑通过一次再改成 verified（A12 不许编）。
 *
 * 文件：~/.dsh/yuyu/cookbook.json
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const FILE = path.join(os.homedir(), '.dsh', 'yuyu', 'cookbook.json')

function readAll() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'))
    return j && typeof j === 'object' ? j : {}
  } catch {
    return {}
  }
}

function writeAll(obj) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true })
  fs.writeFileSync(FILE, JSON.stringify(obj, null, 2), 'utf8')
}

/** 取一条流程；没有返回 null。 */
export function getFlow(id) {
  const all = readAll()
  return all[String(id || '')] || null
}

/**
 * 存/改一条流程。
 * @param {string} id      流程名，例如 'wake-up'、'work-shift'
 * @param {object} entry   {trigger, steps:[{tool,args,note}], verify, status, why}
 */
export function putFlow(id, entry) {
  const all = readAll()
  const key = String(id || '').trim()
  if (!key) return { ok: false, why: '没给流程名' }
  const steps = Array.isArray(entry.steps) ? entry.steps.filter((s) => s && s.tool) : []
  if (!steps.length) return { ok: false, why: 'steps 是空的（至少要一条 {tool,args}）' }
  all[key] = {
    trigger: String(entry.trigger || ''),
    steps,
    verify: String(entry.verify || ''),
    status: entry.status === 'verified' ? 'verified' : 'todo',
    why: String(entry.why || ''),
    updatedAt: new Date().toISOString(),
  }
  writeAll(all)
  return { ok: true, id: key }
}

/** 列全部流程，verified 排前面。 */
export function listFlows() {
  const all = readAll()
  return Object.entries(all)
    .map(([id, v]) => ({ id, ...v }))
    .sort((a, b) => (a.status === b.status ? a.id.localeCompare(b.id) : a.status === 'verified' ? -1 : 1))
}

/** 把一条流程渲染成「照着发」的清单，给模型/人看。 */
export function renderFlow(id) {
  const f = getFlow(id)
  if (!f) return `没有这条流程：${id}`
  const lines = [`【${id}】${f.status === 'verified' ? '已验证' : '未验证（跑通过一次再标）'}`]
  if (f.trigger) lines.push(`什么时候用：${f.trigger}`)
  f.steps.forEach((s, i) => {
    const args = s.args && Object.keys(s.args).length ? JSON.stringify(s.args) : ''
    lines.push(`${i + 1}. ${s.tool} ${args}${s.note ? `   // ${s.note}` : ''}`)
  })
  if (f.verify) lines.push(`怎么算成功：${f.verify}`)
  return lines.join('\n')
}

export const COOKBOOK_FILE = FILE
export default { getFlow, putFlow, listFlows, renderFlow }
