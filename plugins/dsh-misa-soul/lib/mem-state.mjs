// dsh-misa-soul · mem-state —— 记忆条目的「强度 / 信任」旁路状态（2026-12-11）
//
// 为什么单独一个文件：我们的记忆本体是 shared/ 下的 md、causal.jsonl、历史页，
// 格式不能动（人也要读）。所以强度、访问次数、信任态这些「运行时状态」旁路存放，
// 按「文件 + 片段前 80 字 hash」做 key，跟 rag 索引的 chunk 一一对上。
// 哪天想撤，删掉这个文件即可回到原样。
//
// 三个来源：
//   ① 衰减 + 强化：借 dsh-forget-me-not 的艾宾浩斯公式（参数原封不动）
//   ② 信任状态机：借 dsh-auto-memory 的 candidate / verified / disputed / superseded
//   ③ 审计：每次召回留一行，记「检索到几条、注入几条、谁被 trust 拦下」

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const STATE_FILE = path.join(os.homedir(), '.dsh', 'im', 'state', 'mem-state.json')
const AUDIT_FILE = path.join(os.homedir(), '.dsh', 'im', 'state', 'mem-audit.jsonl')
const DAY = 86400 * 1000

// —— 艾宾浩斯参数（照 dsh-forget-me-not lib/core/brain.js:23-28）——
const ARCHIVE = 0.12 // 强度低于它 → 标记 archived（不删）
const LN = Math.log(1 / 0.12) // ≈ 2.1203
const BASE_MIN_DAYS = 6 // importance=0 时能撑 6 天
const BASE_SPAN_DAYS = 84 // importance=1 时 6+84=90 天
const REVIEW_GAIN = 1.6 // 每复习一次，稳定期 ×1.6
const REVIEW_CAP = 6 // 最多叠 6 次（1.6^6≈16.8 倍封顶）
const REVIEW_GATE_MS = DAY / 2 // 距上次不足半天不算复习（防刷分）

let cache = null
let dirty = false
let saveTimer = null

function emptyState() {
  return { version: 1, items: {} }
}

function load() {
  if (cache) return cache
  try {
    const j = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8').replace(/^\uFEFF/, ''))
    cache = j && typeof j === 'object' && j.items ? j : emptyState()
  } catch {
    cache = emptyState()
  }
  return cache
}

function scheduleSave() {
  dirty = true
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    if (!dirty) return
    dirty = false
    try {
      fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true })
      fs.writeFileSync(STATE_FILE, JSON.stringify(load(), null, 0), 'utf8')
    } catch {
      /* 写不了就算了，不影响检索 */
    }
  }, 2000)
  if (typeof saveTimer.unref === 'function') saveTimer.unref()
}

/** 片段 key：文件 + 文本前 80 字，跟 rag 的 chunk 口径一致。 */
export function keyOf(file, text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 80)
  return `${String(file || '')}|${t}`
}

function entry(key, create = true) {
  const st = load()
  let e = st.items[key]
  if (!e && create) {
    // first:true —— 新条目第一次被召回必须算强化，不能被「半天闸门」挡掉
    e = { ac: 0, last: Date.now(), imp: 0.5, trust: 'candidate', arch: false, first: true }
    st.items[key] = e
    scheduleSave()
  }
  return e || null
}

/** 强度：0~1，越接近 1 越牢。公式见文件头。 */
export function strengthOf(key, now = Date.now()) {
  const e = entry(key, false)
  if (!e) return 1 // 没记录过 = 新东西，按满强度算，别一上来就压
  const imp = Math.max(0, Math.min(1, Number(e.imp) || 0.5))
  const baseDays = BASE_MIN_DAYS + BASE_SPAN_DAYS * imp
  const S = (baseDays / LN) * Math.pow(REVIEW_GAIN, Math.min(Number(e.ac) || 0, REVIEW_CAP))
  const days = Math.max(0, now - (Number(e.last) || now)) / DAY
  return Math.exp(-days / S)
}

/** 是否已被标归档（弱到不主动注入，但仍能被检索到）。 */
export function isArchived(key) {
  const e = entry(key, false)
  return Boolean(e && e.arch)
}

/** 信任态：candidate / verified / disputed / superseded。没记录过按 candidate。 */
export function trustOf(key) {
  const e = entry(key, false)
  return (e && e.trust) || 'candidate'
}

/** 设置信任态；内容一变应该由调用方置回 candidate。 */
export function setTrust(key, trust) {
  const ok = ['candidate', 'verified', 'disputed', 'superseded']
  if (!ok.includes(trust)) return false
  const e = entry(key)
  if (!e) return false
  e.trust = trust
  scheduleSave()
  return true
}

/** 被召回一次 = 强化一次；半天内重复召回不算（防刷分）。 */
export function reinforce(key, now = Date.now()) {
  const e = entry(key)
  if (!e) return { reinforced: false }
  const gap = now - (Number(e.last) || 0)
  if (!e.first && gap < REVIEW_GATE_MS && !e.arch) {
    e.last = now // 只更新时间，不涨次数
    scheduleSave()
    return { reinforced: false, reason: 'too-soon' }
  }
  e.first = false
  e.ac = Math.min((Number(e.ac) || 0) + 1, 99)
  e.last = now
  const revived = Boolean(e.arch)
  e.arch = false
  scheduleSave()
  return { reinforced: true, revived, ac: e.ac }
}

/** 扫一遍：强度掉到线下的标 archived（永不删）。返回本次新归档数。 */
export function sweep(now = Date.now()) {
  const st = load()
  let n = 0
  for (const [k, e] of Object.entries(st.items)) {
    if (e.arch) continue
    const s = strengthOf(k, now)
    if (s < ARCHIVE) {
      e.arch = true
      n += 1
    }
  }
  if (n) scheduleSave()
  return n
}

/**
 * 打分加成：把一个 hit 的分数乘上「强度」和「信任」系数。
 * 不信的（disputed / superseded）直接判 0 分——不注入，跟 auto-memory 一个口径。
 */
export function scoreFactor(trust, strength) {
  if (trust === 'disputed' || trust === 'superseded') return 0
  const s = Math.max(0, Math.min(1, Number(strength) || 0))
  const trustBonus = trust === 'verified' ? 1.12 : 0.96 // 确认过的略微提前，没确认的略微靠后
  return (0.8 + 0.2 * s) * trustBonus
}

/** 审计一行：这次召回干了什么。append 失败不影响主流程。 */
export function audit(rec) {
  try {
    fs.mkdirSync(path.dirname(AUDIT_FILE), { recursive: true })
    const line = JSON.stringify({ at: new Date().toISOString(), ...rec }) + '\n'
    fs.appendFileSync(AUDIT_FILE, line, 'utf8')
  } catch {
    /* 审计写不了不影响检索 */
  }
}

/** 给上层的一句话状态（体检用）。 */
export function stats() {
  const st = load()
  const items = Object.values(st.items)
  return {
    total: items.length,
    archived: items.filter((x) => x.arch).length,
    verified: items.filter((x) => x.trust === 'verified').length,
    disputed: items.filter((x) => x.trust === 'disputed').length,
    superseded: items.filter((x) => x.trust === 'superseded').length,
  }
}
