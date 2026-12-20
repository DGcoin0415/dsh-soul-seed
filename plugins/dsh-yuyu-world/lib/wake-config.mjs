// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { textOf } from './remind.mjs'
import { silent } from '../../_shared/silent.mjs'

/**
 * 鱼世界 · 唤醒配置（wake.json）读写与到点归一 2026-12-03 从 index.js 拆出
 * 文件路径和默认值由 index.js 注入；纯本地读写。
 */
import fs from 'node:fs'
import path from 'node:path'
import { readJson, atomicWriteJson, positiveNumber, parseAt, bjDateKey, atSlot } from './time.mjs'
import { pruneRecentAgents } from './wake-agent.mjs'
import { clampParam } from './param-bounds.mjs'

export function makeWakeConfig({ WAKE_FILE, DEFAULT_WAKE_AT, DEFAULT_WAKE_CONFIG, WAKE_AT_WINDOW, WAKE_KINDS_DEFAULT }) {
  const DEFAULT_AT_TEXT = new Map(DEFAULT_WAKE_AT.map((x) => [x.at, x.text]))
  
  /** 一条到点项：认 "HH:MM=说的话"、"HH:MM"、{at, text}；认不出返回 null。 */
  function normalizeWakeAtItem(raw) {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const at = String(raw.at == null ? '' : raw.at).trim()
      if (!parseAt(at)) return null
      const text = String(raw.text == null ? '' : raw.text).trim() || DEFAULT_AT_TEXT.get(at) || `到 ${at} 了，看看世界现在什么样`
      return { at, text }
    }
    const s = String(raw == null ? '' : raw).trim()
    if (!s) return null
    const eq = s.indexOf('=')
    const atRaw = (eq >= 0 ? s.slice(0, eq) : s).trim().padStart(5, '0')
    if (!parseAt(atRaw)) return null
    const textRaw = eq >= 0 ? s.slice(eq + 1).trim() : ''
    const text = textRaw || DEFAULT_AT_TEXT.get(atRaw) || `到 ${atRaw} 了，看看世界现在什么样`
    return { at: atRaw, text }
  }
  
  function normalizeWakeAt(list) {
    if (!Array.isArray(list)) return []
    return list.map(normalizeWakeAtItem).filter(Boolean)
  }
  
  /**
   * 现在到点的项目（±2 分钟）；当天已经叫过的那个点不算。
   * @returns {{at: string, text: string, slot: number} | null}
   */
  function dueWakeAt(wakeAt, now, fired) {
    const day = bjDateKey(now)
    const done = new Set(Array.isArray(fired) ? fired : [])
    let best = null
    for (const item of Array.isArray(wakeAt) ? wakeAt : []) {
      const slot = atSlot(now, item.at)
      if (slot == null) continue
      if (Math.abs(now - slot) > WAKE_AT_WINDOW) continue
      if (done.has(`${day}|${item.at}`)) continue
      if (!best || slot > best.slot) best = { at: item.at, text: item.text, slot }
    }
    return best
  }
  
  /** 静音时段端点：认 "HH:MM"/"H:MM"，认不出用默认（2026-12-09 加）。 */
  function normalizeQuietAt(v, fallback) {
    const s = String(v == null ? '' : v).trim().padStart(5, '0')
    return parseAt(s) ? s : fallback
  }

  function normalizeWakeConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {}
    const kinds = Array.isArray(src.kinds)
      ? src.kinds.map((k) => String(k == null ? '' : k).trim()).filter(Boolean)
      : WAKE_KINDS_DEFAULT.slice()
    return {
      enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_WAKE_CONFIG.enabled,
      // 2026-12-09：上限不再写死在 9 / 5，统一按 param-bounds.mjs 夹，
      // 否则自进化调完又被读回来顶回去（调了等于没调）。
      idleMin: clampParam('idleMin', positiveNumber(src.idleMin, DEFAULT_WAKE_CONFIG.idleMin)),
      gapMin: clampParam('gapMin', positiveNumber(src.gapMin, DEFAULT_WAKE_CONFIG.gapMin)),
      dayMax: positiveNumber(src.dayMax, DEFAULT_WAKE_CONFIG.dayMax),
      // 限时活强制唤醒的最小间隔（分钟），0 = 不限制
      urgentGapMin: clampParam(
        'urgentGapMin',
        (() => {
          const raw = Number(src.urgentGapMin)
          const base = Number.isFinite(raw) && raw >= 0 ? raw : (DEFAULT_WAKE_CONFIG.urgentGapMin ?? 2)
          return base
        })(),
      ),
      kinds,
      // 2026-12-09 master 定：睡觉时段静音（默认 23:00–07:30），人在睡就一条都不叫。
      quietEnabled: src.quietEnabled !== false,
      quietStart: normalizeQuietAt(src.quietStart, DEFAULT_WAKE_CONFIG.quietStart || '23:00'),
      quietEnd: normalizeQuietAt(src.quietEnd, DEFAULT_WAKE_CONFIG.quietEnd || '07:30'),
      // 没配过用默认时刻表；配成 [] 就是清空、不按到点叫
      wakeAt: Array.isArray(src.wakeAt) ? normalizeWakeAt(src.wakeAt) : DEFAULT_WAKE_CONFIG.wakeAt.map((x) => ({ ...x })),
      target: String(src.target || '').trim(),
    }
  }
  
  function normalizeWakeFile(raw) {
    const src = raw && typeof raw === 'object' ? raw : {}
    // 2026-12-04 修：以前只返回 13 个固定字段，别的字段（lastClothesCheckAt、alarms、
    // lastNowText、chargeHomeAt、fishCount、deliveryCount、lastOrderTipAt、lastBoardAt、
    // resumeCheckAt、lastActionAt…）每次 readWake() 都被丢掉，下一次 saveWake() 再落盘时
    // 就永久没了 —— 限流永远读到 0、闹钟整体失效。这里先透传，再对已知字段做校验/纠正。
    return {
      ...src,
      version: 1,
      config: normalizeWakeConfig(src.config),
      cursor: String(src.cursor || ''),
      lastWakeAt: Number(src.lastWakeAt) || 0,
      lastWakeReason: String(src.lastWakeReason || ''),
      day: String(src.day || ''),
      dayCount: Number(src.dayCount) || 0,
      fired: Array.isArray(src.fired) ? src.fired.map((x) => String(x)) : [],
      news: Array.isArray(src.news) ? src.news.map(textOf).slice(-30) : [],
      // 事件指纹（2026-12-03 并入 fishworld-reminder 去重）：服务端重推同一事件不再重复进队列
      seen: Array.isArray(src.seen) ? src.seen.map((x) => String(x)).slice(-500) : [],
      // 唤醒对象落盘（2026-11-28 修：以前只存内存，重启就丢，target 空时多会话直接不叫）
      learnedAgentId: String(src.learnedAgentId || '').trim(),
      learnedAt: Number(src.learnedAt) || 0,
      // 最近用过鱼世界工具的会话 { id: 毫秒 }，learnedAgentId 过期时按它挑最近活跃的
      recentAgents: pruneRecentAgents(src.recentAgents, Date.now()),
    }
  }
  
  function readWake() {
    return normalizeWakeFile(readJson(WAKE_FILE, {}))
  }
  
  /**
   * 写 wake.json。唤醒对象那几段以「更新的那份」为准：
   * 定时循环和工具调用可能同时改这份文件，谁后写都不该把对方刚记下的对象冲掉。
   */
  function saveWake(wake) {
    try {
      const disk = normalizeWakeFile(readJson(WAKE_FILE, {}))
      const diskLearned = Number(disk.learnedAt) || 0
      if (diskLearned > (Number(wake.learnedAt) || 0)) {
        wake.learnedAgentId = disk.learnedAgentId
        wake.learnedAt = diskLearned
      }
      const merged = { ...(disk.recentAgents || {}) }
      for (const [id, at] of Object.entries(wake.recentAgents || {})) {
        const ts = Number(at) || 0
        if (!(Number(merged[id]) >= ts)) merged[id] = ts
      }
      wake.recentAgents = pruneRecentAgents(merged, Date.now())
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/wake-config.mjs", e) }
    atomicWriteJson(WAKE_FILE, wake)
  }
  
  function ensureWake() {
    try {
      // wake.json 所在目录（~/.dsh/yuyu）和它的 log 子目录；不再依赖注入的 YUYU_DIR/LOG_DIR
      fs.mkdirSync(path.dirname(WAKE_FILE), { recursive: true })
      fs.mkdirSync(path.join(path.dirname(WAKE_FILE), 'log'), { recursive: true })
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/wake-config.mjs", e) }
    if (!fs.existsSync(WAKE_FILE)) saveWake(normalizeWakeFile({}))
    return readWake()
  }

  return {
    normalizeWakeAtItem,
    normalizeWakeAt,
    dueWakeAt,
    normalizeWakeConfig,
    normalizeWakeFile,
    readWake,
    saveWake,
    ensureWake,
  }
}
// 2026-12-05 master 定：回执闹钟清掉——自己发出去的命令回执被做成「到点」推回来（20:34 发 go、20:37 收到）。
// 到达/结束下一 tick 会自己拉状态核对；到点只认 planner 排程和 config 的 wakeAt。
// wake.alarms 字段仍在（wake-tick 读它做去重），只是不再由回执生成。
