/**
 * 鱼世界 · 唤醒 API（拉 notify/state、拼唤醒文本）2026-12-03 从 index.js 拆出
 * 密钥读取、接口地址、超时由 index.js 注入。
 */
import fs from 'node:fs'
import crypto from 'node:crypto'
import { truncate, hmMinutes } from './time.mjs'
import { actionHintFor } from './hints.mjs'

export function makeWakeApi({ readKey, KEY_FILES, API_BASE, WAKE_TIMEOUT, McpHttpError }) {
  function readWatchKey() {
    const fromEnv = String(process.env.FW_WATCH_KEY || '').trim()
    if (fromEnv) return fromEnv
    for (const file of KEY_FILES) {
      try {
        const text = fs.readFileSync(file, 'utf8')
        const m = /(?:^|\n)\s*FW_WATCH_KEY\s*=\s*(.+?)\s*(?:\r?\n|$)/.exec(text)
        const val = m ? m[1].trim().replace(/^["']|["']$/g, '') : ''
        if (val) return val
      } catch {}
    }
    return readKey()
  }
  
  /** 带 key 的只读 GET，超时 8 秒。 */
  async function apiGet(pathname, { timeout = WAKE_TIMEOUT } = {}) {
    // 2026-12-03：/v1/notify 用操作密钥（fw_）——观看密钥（fwr_）作废时整条唤醒会 401 全灭。
    const key = readKey() || readWatchKey()
    if (!key) {
      throw new Error('找不到 FW_KEY：环境变量 FW_KEY，或 ' + KEY_FILES.join(' / ') + ' 里的 FW_KEY=...')
    }
    let res
    try {
      res = await fetch(API_BASE + pathname, {
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(timeout),
      })
    } catch (e) {
      throw new Error(`连不上鱼的世界：${e?.message || e}`)
    }
    let text = ''
    try {
      text = await res.text()
    } catch (e) {
      throw new Error(`读鱼的世界响应失败：${e?.message || e}`)
    }
    if (!res.ok) throw new McpHttpError(res.status, text, truncate)
    try {
      return JSON.parse(text)
    } catch {
      throw new Error(`鱼的世界返回的不是 JSON：${truncate(text, 200)}`)
    }
  }
  
  /** 唤醒里最多列几条通知（多了太吵，master 2026-11-28 定） */
  const WAKE_NEWS_MAX = 3
  /** 只推最近这么多分钟内的通知，更旧的算过时（master 2026-11-28 定） */
  const WAKE_NEWS_FRESH_MIN = 10
  /** 不值得单独推的碎事：钓鱼过程、发呆这类流水 */
  const WAKE_NEWS_NOISE = /浮漂|收竿时钩上空空的|发呆|状态：|钓鱼：/
  
  /** 「14:52」→ 892；认不出就 null */
  
  /** 拼唤醒内容：到点说那句话，有通知就念通知，都没有就是闲着了。 */
  // 通知到手就附一句「接下来该干什么」（2026-12-03 master 定：动作提示靠代码生成，不写进规则）
  
  function composeWakeText({ news = [], idleMinutes = NaN, atDue = null, nowTime = '' } = {}) {
    if (atDue && atDue.text) return `【鱼的世界】${atDue.text}`
    const nowMin = hmMinutes(nowTime)
    const useful = (Array.isArray(news) ? news : [])
      .map((x) => String(x == null ? '' : x).replace(/^【鱼的世界】\s*/, '').trim())
      .filter((x) => {
        if (!x || WAKE_NEWS_NOISE.test(x)) return false
        if (nowMin == null) return true
        const t = hmMinutes(x)
        if (t == null) return true
        let d = Math.abs(t - nowMin)
        if (d > 720) d = 1440 - d
        return d <= WAKE_NEWS_FRESH_MIN
      })
    if (useful.length) {
      const shown = useful.slice(-WAKE_NEWS_MAX)
      const rest = useful.length - shown.length
      const body = shown.map((x) => `• ${x}`).join('\n')
      const hint = actionHintFor(shown.join('\n'))
      return `【鱼的世界】\n${body}${rest > 0 ? `\n…还有 ${rest} 条` : ''}${hint ? `\n${hint}` : ''}（详情 world_now）`
    }
    const mins = Number.isFinite(idleMinutes) ? `${Math.round(idleMinutes)} 分钟` : '好一阵子'
    return `【鱼的世界】你闲着 ${mins}了。先自检：①手上有正在做的事吗？在做、没断就接着做；断了就续上原来的事。②回执里给的时间点过了还没收到完成通知，就拉一次 world_now 看卡在哪、补一步（断链自愈，2026-12-02 master 定）。③手头真没事，就从 任务.md 挑一件今天该做的，就近去办（就近=先看当前位置几分钟能到）。`
  }
  
  /** 一条 user 角色的独立消息；source 用 schedule，和 DSH 自己的定时投递同一路。 */
  function wakeMessage(text) {
    return {
      id: crypto.randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'schedule' },
    }
  }

  return { readWatchKey, apiGet, composeWakeText, wakeMessage }
}
