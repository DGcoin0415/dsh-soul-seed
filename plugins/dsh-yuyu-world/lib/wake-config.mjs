/**
 * 鱼世界 · 唤醒配置（wake.json）读写与到点归一 2026-12-03 从 index.js 拆出
 * 文件路径和默认值由 index.js 注入；纯本地读写。
 */
import fs from 'node:fs'
import path from 'node:path'
import { readJson, atomicWriteJson, positiveNumber, parseAt, bjDateKey, atSlot } from './time.mjs'
import { pruneRecentAgents } from './wake-agent.mjs'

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
  
  function normalizeWakeConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {}
    const kinds = Array.isArray(src.kinds)
      ? src.kinds.map((k) => String(k == null ? '' : k).trim()).filter(Boolean)
      : WAKE_KINDS_DEFAULT.slice()
    return {
      enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_WAKE_CONFIG.enabled,
      idleMin: Math.min(positiveNumber(src.idleMin, DEFAULT_WAKE_CONFIG.idleMin), 9),
      gapMin: Math.min(positiveNumber(src.gapMin, DEFAULT_WAKE_CONFIG.gapMin), 5),
      dayMax: positiveNumber(src.dayMax, DEFAULT_WAKE_CONFIG.dayMax),
      // 限时活强制唤醒的最小间隔（分钟），0 = 不限制；最多 10 分钟
      urgentGapMin: (() => {
        const raw = Number(src.urgentGapMin)
        const base = Number.isFinite(raw) && raw >= 0 ? raw : (DEFAULT_WAKE_CONFIG.urgentGapMin ?? 2)
        return Math.min(base, 10)
      })(),
      kinds,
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
      news: Array.isArray(src.news) ? src.news.map((x) => String(x)).slice(-30) : [],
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
    } catch {}
    atomicWriteJson(WAKE_FILE, wake)
  }
  
  function ensureWake() {
    try {
      // wake.json 所在目录（~/.dsh/yuyu）和它的 log 子目录；不再依赖注入的 YUYU_DIR/LOG_DIR
      fs.mkdirSync(path.dirname(WAKE_FILE), { recursive: true })
      fs.mkdirSync(path.join(path.dirname(WAKE_FILE), 'log'), { recursive: true })
    } catch {}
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

/**
 * 回执闹钟（2026-12-04 从 index.js 拆出，2026-12-04 晚并入 wake-config：
 * 两者都只管 wake.json 里的字段，合成一个模块少一条依赖）。
 *
 * 回执里带时间就顺手定一个当天闹钟，不只外卖，走路/吃饭/上班/钓鱼都算。
 * 依赖由外面传，模块本身不碰文件系统，方便单测。
 */
export function makeAlarms({ readWake, saveWake, bjDateKey, now = () => Date.now() } = {}) {
  return function registerAlarmFromText(tool, text) {
    if (!/^world_(go|do)$/.test(String(tool))) return
    if (typeof readWake !== 'function' || typeof saveWake !== 'function') return
    const s = String(text || '')
    const norm = (h, m) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
    let at = ''
    // ① 时段「14:27–15:27」取结束时间
    const range = s.match(/(\d{1,2}):(\d{2})\s*[–—~－-]\s*(\d{1,2}):(\d{2})/)
    if (range) at = norm(range[3], range[4])
    // ② 「HH:MM 到 / 结束 / 好 / 吃完 / 下班」；带「前」的是最后期限，不算
    if (!at) {
      const kw = s.match(/(\d{1,2}):(\d{2})\s*(?:到|结束|好|吃完|下班|收竿)/)
      if (kw) at = norm(kw[1], kw[2])
    }
    if (!/^\d{2}:\d{2}$/.test(at)) return
    // 延后 1 分钟再响，防游戏回执慢一拍（2026-12-03 master 定）
    {
      const [h0, m0] = at.split(':').map(Number)
      const total = h0 * 60 + m0 + 1
      if (total < 24 * 60) at = norm(Math.floor(total / 60), total % 60)
    }
    const t = typeof now === 'function' ? now() : Date.now()
    const nowHm = new Date(t + 8 * 3600_000).toISOString().slice(11, 16)
    if (at <= nowHm) return // 已经过点的不记，免得立刻白叫一次
    const date = typeof bjDateKey === 'function' ? bjDateKey(t) : new Date(t + 8 * 3600_000).toISOString().slice(0, 10)
    const wake = readWake()
    if (!wake || typeof wake !== 'object') return
    if (!Array.isArray(wake.alarms)) wake.alarms = []
    if (wake.alarms.some((a) => a && a.date === date && a.at === at)) return
    wake.alarms.push({
      at,
      date,
      text: `到点 ${at}：${s.replace(/\s+/g, ' ').slice(0, 80)}。响时先 world_now 拉一眼完整信息（几点走、几点到、耗多久）再动（2026-12-02 master 定）`,
    })
    if (wake.alarms.length > 8) wake.alarms = wake.alarms.slice(-8)
    saveWake(wake)
  }
}
