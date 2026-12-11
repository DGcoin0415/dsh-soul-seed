/**
 * fact-slots.mjs —— 事实槽位（2026-12-08，借鉴「棱镜」插件的 P2 状态层）
 *
 * 解决的事：同一个事实被更新多次（住址、手机、模型、端口、称呼、偏好…），
 * 旧值不能还当有效值被检索出来。做法：
 *   - 每条事实一行：{ id, who, slot, value, at, validTo, supersededBy, source }
 *   - 写入时同 (who, slot) 已有当前值：值相同 → NOOP；值不同 → 旧行标 validTo + supersededBy，追加新行
 *   - 检索只回「当前值」（validTo 为空）；旧值可追溯（谁被谁取代）
 *
 * 纯规则、0 token、不调模型。文件：~/.dsh/memory-index/facts.jsonl（可用 DSH_MEMORY_INDEX 覆盖）
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

const INDEX_DIR = process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
const FACTS_FILE = path.join(INDEX_DIR, 'facts.jsonl')

/**
 * 槽位规则：slot 名 → 正则（命中即认为这句话在讲这个槽位的值）。
 * 顺序有讲究：先专后泛，短的放后面，避免「账号」抢了「账号密码」。
 */
export const SLOT_RULES = [
  // 联系方式
  { slot: '手机号', re: /(?:手机|电话|联系方式)[^\d]{0,6}(1[3-9]\d{9})/ },
  { slot: '手机号', re: /(1[3-9]\d{9})[^\n]{0,6}(?:是我|手机|电话)/ },
  { slot: '邮箱', re: /([\w.+-]+@[\w-]+\.[\w.]+)/ },
  { slot: '微信号', re: /(?:微信|weixin|wx)[:：\s]{0,3}([a-zA-Z][-_a-zA-Z0-9]{5,19})/ },
  // 住址 / 位置（2026-12-08 收紧：排除 URL 里的「地址」）
  { slot: '住址', re: /(?:住在|家住|搬家到|搬到|迁到)[：:\s]{0,4}([^\n，。；;]{2,30})/ },
  { slot: '住址', re: /(?:^|[^接口])地址[：:\s]{0,3}([^\n，。；;h]{2,30})/ },
  { slot: '工作单位', re: /(?:在|于)([^\n，。；;]{2,20}(?:公司|单位|医院|学校|银行|局|所|厂))(?:上班|工作|任职)/ },
  { slot: '职位', re: /(?:职位是|担任|职称是|我是)([^\n，。；;]{2,15}(?:工程师|经理|主管|组长|主任|老师|医生|会计|司机|文员))/ },
  // 称呼 / 身份
  { slot: '称呼', re: /(?:叫他|叫她|喊他|喊她|这么称呼他|称呼(?:是|为))[：:\s]{0,3}([^\n，。；;|/]{1,12})/ },
  { slot: '自称', re: /(?:我叫|我的名字是|我是)([\u4e00-\u9fa5]{2,4})(?:[，。\s]|$)/ },
  // 技术配置（模型 / 端口 / 地址 / 库）
  { slot: '模型', re: /(?:模型(?:改成|换成|用的是|用)|model)[：:\s]{0,4}([a-zA-Z0-9._:/-]{3,40})/ },
  { slot: '端口', re: /(?:(?:端口|port)[：:\s]{0,3}(\d{2,5}))|(127\.0\.0\.1:(\d{2,5}))/ },
  { slot: '接口地址', re: /(https?:\/\/[^\s，。；;"'）)]{8,120})/ },
  { slot: '路径', re: /(?:路径(?:是|改成|换成|在)|装(?:在|到))[：:\s]{0,3}([A-Za-z]:\\[^\s，。；;]{2,120})/ },
  // 偏好 / 习惯（2026-12-08 收紧：只认第一人称「我…」，且值里不许有表格/长破折号残留）
  { slot: '偏好', re: /我(?:更)?(?:喜欢|偏爱|爱用|习惯用)[：:\s]{0,3}([^|\n，。；;—]{2,24})/ },
  { slot: '忌口', re: /我(?:不吃|忌口|对[^\n]{1,8}过敏)[：:\s]{0,3}([^|\n，。；;—]{1,16})/ },
  { slot: '作息', re: /我(?:每天|每早|每晚|每周[一二三四五六日天])[^\n，。；;|—]{0,10}(?:[0-9]{1,2}[点时][0-9]{0,2}分?)[^\n，。；;|—]{0,12}/ },
]

/**
 * 值清洗 + 有效性判定（2026-12-08）：抽出来的东西经常是表格/规则行碎片，
 * 宁可漏抽也不能把垃圾当事实记。
 */
const BAD_VALUE = /[|[\]{}<>]|——|\.\.\.|…{2,}/
function plausibleValue(slot, value) {
  const v = String(value || '').trim()
  if (v.length < 2) return false
  if (BAD_VALUE.test(v)) return false
  if (/^(?:身份|习惯|目标|关系|性格|偏好|禁令|口径|结论|作废)/.test(v)) return false
  // 住址/称呼这类：不许是 URL、不许带括号解释、不许是纯英文
  if (slot === '住址' && (/^https?:/.test(v) || /^[A-Za-z0-9.:/-]+$/.test(v))) return false
  if (slot === '称呼' && (/^[（(]/.test(v) || /^[A-Za-z]+$/.test(v))) return false
  // 偏好/忌口/作息这类自由文本，太短或像分类词的一律不要
  if (['偏好', '忌口'].includes(slot) && /^(?:\/|、)/.test(v)) return false
  return true
}

function normValue(v) {
  return String(v || '')
    .replace(/[\s\u3000]+/g, ' ')
    .replace(/^[：:，,。.\-\s]+|[：:，,。.\-\s]+$/g, '')
    .slice(0, 120)
}
function valueKey(v) {
  return normValue(v).toLowerCase().replace(/[，。；：、\s"'“”‘’（）()]/g, '')
}
function idOf(who, slot, value) {
  return 'f-' + crypto.createHash('sha1').update(`${who}\u0000${slot}\u0000${value}`).digest('hex').slice(0, 14)
}

function readAll() {
  try {
    return fs
      .readFileSync(FACTS_FILE, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l)
        } catch {
          return null
        }
      })
      .filter(Boolean)
  } catch {
    return []
  }
}
function writeAll(rows) {
  fs.mkdirSync(INDEX_DIR, { recursive: true })
  const tmp = FACTS_FILE + '.tmp'
  fs.writeFileSync(tmp, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''), 'utf8')
  fs.renameSync(tmp, FACTS_FILE)
}

/** 从一句话里抽事实槽位（可能 0 条或多条）。 */
export function factCandidates(text, { who = '' } = {}) {
  const t = String(text || '')
  if (!t) return []
  const out = []
  const used = new Set()
  for (const rule of SLOT_RULES) {
    const m = t.match(rule.re)
    if (!m) continue
    if (used.has(rule.slot)) continue
    // 端口那条有两个捕获组，取第一个非空的
    const value = normValue(m[1] || m[2] || '')
    if (!value) continue
    if (!plausibleValue(rule.slot, value)) continue
    used.add(rule.slot)
    out.push({ who: who || '', slot: rule.slot, value })
  }
  return out
}

/**
 * 写一条事实。值相同 → NOOP；不同 → 旧值标 superseded。
 * @returns {{ok:boolean, action:'add'|'supersede'|'noop', id?:string, superseded?:string}}
 */
export function upsertFact({ who = '', slot, value, source = '', at } = {}) {
  const s = String(slot || '').trim()
  const v = normValue(value)
  if (!s || !v) return { ok: false, error: 'slot / value 不能为空' }
  const now = at || new Date().toISOString()
  const rows = readAll()
  const cur = rows.find((r) => r.slot === s && (r.who || '') === (who || '') && !r.validTo)
  if (cur && valueKey(cur.value) === valueKey(v)) return { ok: true, action: 'noop', id: cur.id }
  const id = idOf(who || '', s, v)
  const row = { id, who: who || '', slot: s, value: v, at: now, validTo: null, supersededBy: null, source: String(source || '').slice(0, 120) }
  if (cur) {
    cur.validTo = now
    cur.supersededBy = id
  }
  rows.push(row)
  writeAll(rows)
  return { ok: true, action: cur ? 'supersede' : 'add', id, superseded: cur ? cur.id : undefined }
}

/** 当前有效的事实（validTo 为空），可按槽位/人/关键词过滤。 */
export function currentFacts({ slot, who, q, limit = 50 } = {}) {
  let rows = readAll().filter((r) => !r.validTo)
  if (slot) rows = rows.filter((r) => r.slot === slot)
  if (who) rows = rows.filter((r) => (r.who || '') === who)
  if (q) {
    const needle = String(q)
    rows = rows.filter((r) => `${r.slot} ${r.value} ${r.who}`.includes(needle))
  }
  rows.sort((a, b) => String(b.at).localeCompare(String(a.at)))
  return rows.slice(0, limit)
}

/** 全部事实（含已被取代的），用来追溯「以前是啥、谁取代的」。 */
export function allFacts({ slot, who, limit = 100 } = {}) {
  let rows = readAll()
  if (slot) rows = rows.filter((r) => r.slot === slot)
  if (who) rows = rows.filter((r) => (r.who || '') === who)
  rows.sort((a, b) => String(b.at).localeCompare(String(a.at)))
  return rows.slice(0, limit)
}

export function factStats() {
  const rows = readAll()
  const live = rows.filter((r) => !r.validTo)
  const bySlot = new Map()
  for (const r of live) bySlot.set(r.slot, (bySlot.get(r.slot) || 0) + 1)
  return {
    ok: true,
    total: rows.length,
    live: live.length,
    superseded: rows.length - live.length,
    slots: [...bySlot.entries()].sort((a, b) => b[1] - a[1]),
    file: FACTS_FILE,
  }
}

/**
 * 给检索命中打标：命中文本里出现了某个「已被取代的旧值」，就标 status=superseded。
 * 只认足够具体的值（≥4 字、且该槽位确实发生过取代），避免误杀。
 */
export function annotateHits(hits = []) {
  let rows = []
  try {
    rows = readAll()
  } catch {
    return hits
  }
  const dead = rows.filter((r) => r.validTo && valueKey(r.value).length >= 4)
  if (!dead.length) return hits
  const liveBySlot = new Map()
  for (const r of rows.filter((x) => !x.validTo)) liveBySlot.set(`${r.who}|${r.slot}`, r.value)
  return hits.map((h) => {
    const text = valueKey(h.text || h.snippet || '')
    if (!text) return h
    for (const d of dead) {
      const k = valueKey(d.value)
      if (k && text.includes(k)) {
        return {
          ...h,
          status: 'superseded',
          supersededBy: d.supersededBy || '',
          currentValue: liveBySlot.get(`${d.who}|${d.slot}`) || '',
          slotNote: `${d.slot} 已更新：旧「${d.value}」→ 现「${liveBySlot.get(`${d.who}|${d.slot}`) || '?'}」`,
        }
      }
    }
    return h
  })
}
