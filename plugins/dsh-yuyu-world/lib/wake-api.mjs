// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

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
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/wake-api.mjs", e) }
    }
    return readKey()
  }
  
  /** 带 key 的只读 GET，超时 8 秒。 */
  async function apiGet(pathname, { timeout = WAKE_TIMEOUT } = {}) {
    // 2026-12-03：/v1/notify 用操作密钥（fw_）——观看密钥（fwr_）作废时整条唤醒会 401 全灭。
    // 2026-12-09 教训：我照接口文档「文档建议用观看密钥」改成优先 fwr_，结果那把 fwr_ 早就作废，
    //   从 18:42 起每 45 秒一条 HTTP 401，唤醒整条断了 9 分钟。
    //   文档说的是「可以」用 fwr_，不是「必须」；而手上这把 fwr_ 无效。
    //   所以：先试操作密钥 fw_（实证可用），它缺失时才退回观看密钥。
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
  
  // 2026-12-12 master 定（光写规则不执行=没有）：每轮注入直接带「现状是几点拉的」，
  // 过期就明说别用——不靠会话记得去拉。
  function stateAgeLine(nowText, nowTime) {
    const m = String(nowText || '').match(/(\d{1,2}):(\d{2})/)
    const curMin = hmMinutes(nowTime)
    if (!m || curMin == null) return ''
    const snapMin = Number(m[1]) * 60 + Number(m[2])
    let age = curMin - snapMin
    if (age < 0) age += 1440
    if (age <= 2) return `\n现状（${m[0]} 拉的）：是最新的，位置/电量直接用`
    return `\n现状是 ${m[0]} 拉的，已经过 ${Math.round(age)} 分钟——位置/电量/在做/店开没开这类别用这份，先拉一次 world_now`
  }

  function composeWakeText({ news = [], idleMinutes = NaN, atDue = null, nowTime = '', nowText = '', onShown = null, newsSeen = null } = {}) {
    // 2026-12-06 master 定：这是插件自动提醒，不是他问话——他若有没答的问题，先答他，别拿这条当问句回。
    const TAIL = '\n（这条是插件自动提醒，不是 master 的问话；他若有还没答的问题，先回答他，再处理这条）'
    if (atDue && atDue.text) return `【鱼的世界】${atDue.text}${TAIL}`
    const nowMin = hmMinutes(nowTime)
    const useful = (Array.isArray(news) ? news : [])
      .map((x) => String(x == null ? '' : x).replace(/^【鱼的世界】\s*/, '').trim())
      .filter((x) => {
        if (!x || WAKE_NEWS_NOISE.test(x)) return false
        // 2026-12-11 master 定（播了别消、没办要再提）：播过一次的 30 分钟内不重复；过了 30 分钟还没办，再提一次。
        if (newsSeen && newsSeen[x]) {
          const seenAt = Number(newsSeen[x]) || 0
          if (Date.now() - seenAt < 30 * 60_000) return false
        }
        if (nowMin == null) return true
        const t = hmMinutes(x)
        if (t == null) return true
        let d = Math.abs(t - nowMin)
        if (d > 720) d = 1440 - d
        // 2026-12-11 master 定（同一句「到了青禾超市」反复弹）：到站通知只保鲜 10 分钟，
        // 之后就不再进提醒；别的动态照原窗口。
        if (/到了|到达|刚到/.test(x)) return d <= 10
        return d <= WAKE_NEWS_FRESH_MIN
      })
    if (useful.length) {
      let shown = useful.slice(-WAKE_NEWS_MAX)
      // 2026-12-07 master 定：能融合提示的就融合——到达提示的 hint 已经带「先看体感」，
      // 单列一条「身体：体感热就脱一层」就重复了，只有没到达提示时才保留它。
      const hasArrive = shown.some((x) => /到了|到达|刚到/.test(x))
      if (hasArrive) shown = shown.filter((x) => !/体感(很)?(热|冷)|体感冷\/热/.test(x))
      const rest = useful.length - shown.length
      const body = shown.map((x) => `• ${x}`).join('\n')
      // 2026-12-11 master 定（播完即消，别靠时间窗口）：这条要推出去了，告诉调用方把它划掉。
      if (typeof onShown === 'function') { try { onShown(shown) } catch (e) { silent("wake-api/onShown", e) } }
      const hint = actionHintFor(shown.join("\n"), nowMin)
      // 2026-12-11 master 定（出门进门都要看车）：带上车停在哪、几成电，别拿旧快照当现状。
      const bikeM = String(nowText || '').match(/电动车：停在([^（(\n]+)[（(]([^)）\n]+)[)）]/)
      const bikeLine = bikeM ? `\n车：停在${bikeM[1].trim()}（${bikeM[2]}）` : ''
      return `【鱼的世界】\n${body}${rest > 0 ? `\n…还有 ${rest} 条` : ''}${hint ? `\n${hint}` : ''}（详情 world_now）${bikeLine}${stateAgeLine(nowText, nowTime)}${TAIL}`
    }
    const idleMin = Number.isFinite(idleMinutes) ? idleMinutes : Infinity
    // 2026-12-11 master 定：刚动过（不到 20 分钟）就别催「手头没事」——在干活/在路上/睡觉时更不该发；
    // 返回空串，调用方据此静默，不占队列。
    if (idleMin < 20) return ''
    // 2026-12-11 master 定：人还在「在做：X」（睡觉/吃饭/上班/赶路）就别催「闲着」——忙着呢，催也是白推。
    if (/在做：/.test(String(nowText || ''))) return ''
    const mins = `${Math.round(idleMin)} 分钟`
    return `【鱼的世界】你闲着 ${mins}了。先自检：①手上有正在做的事吗？在做、没断就接着做；断了就续上原来的事。②回执里给的时间点过了还没收到完成通知，就拉一次 world_now 看卡在哪、补一步（断链自愈，2026-12-02 master 定）。③手头真没事，就从 任务.md 挑一件今天该做的，就近去办（就近=先看当前位置几分钟能到）。${stateAgeLine(nowText, nowTime)}${TAIL}`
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
