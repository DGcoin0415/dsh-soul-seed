// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * 鱼世界 · 家里的事（2026-12-04 从 wake-tick.mjs 拆出来）
 *
 * 收「在家顺手做」的一摊：家务/休闲（打扫、整理、伸展、泡脚、泡茶、听广播、看窗外）、
 * 给主人的盒子、洗衣服、洗澡、换衣/躲雨。行为、顺序、一天一次的限制都跟原来一样。
 *
 * 一个 makeHomeLife() 返回两个函数，wake-tick 在原位置调用，保证顺序不变：
 *   homeChores —— 生活杂项 + 给主人盒子
 *   bodyCare   —— 洗衣 / 洗澡 / 换衣躲雨
 */
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { actOnDecision } from './act.mjs'
import { bjDateKey } from './time.mjs'

/**
 * 2026-12-13 修（master 定的「已排队 ≠ 已出发」）：
 * 世界命令队列里还有真动作（world_go / world_do）没发出去时，
 * 家里这些兜底小动作（打扫/伸展/泡茶…）一律别发——它们会把排队中的真任务挤掉。
 * 只看 queue.json 快照（world-queue.mjs 每次入队/出队都会写）。
 */
export function worldQueueBusy(queueFile = path.join(os.homedir(), '.dsh', 'yuyu', 'queue.json')) {
  try {
    const p = queueFile
    if (!fs.existsSync(p)) return false
    const j = JSON.parse(fs.readFileSync(p, 'utf8'))
    const items = Array.isArray(j && j.items) ? j.items : []
    return items.some((it) => it && (it.tool === 'world_go' || it.tool === 'world_do'))
  } catch {
    return false
  }
}

export function makeHomeLife() {
  /** 生活杂项 + 给主人盒子。 */
  async function homeChores(ctx = {}) {
    const { busy, decideText = '', wake = {}, now = Date.now(), callMcpTool, log = () => {}, saveWake = () => {} } = ctx
    let did = 0
    const news = () => {
      if (!Array.isArray(wake.news)) wake.news = []
      return wake.news
    }

    // 2026-12-13 master 定（删「家里自动生活杂项」）：在家闲着就由插件自己轮着发
    // 打扫/伸展/泡茶/读书这类动作——跟到站补动作、发呆兜底同类，都是替会话拍板，
    // 还会把排队中的真任务挤掉。在家做什么由会话自己定，插件不再自动发。
    const bjHLife = Number(new Date(now + 8 * 3600e3).getUTCHours())
    const queueBusy = worldQueueBusy()
    if (queueBusy) log('队列里还有真动作没发出去，生活杂项让路')

    // 给主人盒子（2026-12-04 补）：在家、能放、今天没放过 → 放一样
    if (!busy && !queueBusy && /你在：家/.test(decideText) && bjHLife >= 8 && bjHLife < 23 && /给主人的盒子/.test(decideText) && String(wake.lastLoveDay || '') !== String(bjDateKey(now))) {
      try {
        const seg = String(decideText).split('给主人的盒子')[1] || ''
        const m = seg.match(/·\s*([^\n]+?)\s+((?:item|dish|food|snack|tea|gift)-[a-z0-9-]+)/)
        if (m) {
          await callMcpTool('world_do', { id: `love-to-${m[2]}` })
          wake.lastLoveDay = String(bjDateKey(now) || '')
          saveWake(wake)
          log(`给主人：${m[1]}`)
          did += 1
        }
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/home-life.mjs", e) }
    }
    return did
  }

  /** 洗衣 / 洗澡 / 换衣躲雨（都走 actOnDecision）。 */
  async function bodyCare(ctx = {}) {
    const { busy, dec = {}, decideText = '', wake = {}, now = Date.now(), callMcpTool, log = () => {}, saveWake = () => {}, markDoing = () => {} } = ctx
    const imDir = path.join(os.homedir(), '.dsh', 'im')
    const news = () => {
      if (!Array.isArray(wake.news)) wake.news = []
      return wake.news
    }
    let did = 0

    // 在家洗衣服（2026-12-03 补，说明书 245 行：world_do laundry）
    if (!busy && dec?.decide?.kind === 'laundry') {
      try {
        const done = await actOnDecision(dec, { callMcpTool, log, now, worldNow: decideText, imDir })
        if (done) {
          markDoing(wake, 'laundry', now)
          log(`自主执行：${done}`)
          if (!news().some((n) => String(typeof n === 'string' ? n : (n && (n.text || n.title)) || '').includes(done))) {
            news().push(`自主执行：${done}`)
          }
          did += 1
        }
      } catch (e3) {
        log(`洗衣执行失败：${e3?.message || e3}`)
      }
    }

    // 回家洗澡（2026-12-03 补，记忆 鱼世界.md 第 18 行：洗澡 bath）
    if (!busy && dec?.decide?.kind === 'bath') {
      try {
        const done = await actOnDecision(dec, { callMcpTool, log, now, worldNow: decideText, imDir })
        if (done) {
          markDoing(wake, 'bath', now)
          log(`自主执行：${done}`)
          if (!news().some((n) => String(typeof n === 'string' ? n : (n && (n.text || n.title)) || '').includes(done))) {
            news().push(`自主执行：${done}`)
          }
          did += 1
        }
      } catch (e4) {
        log(`洗澡执行失败：${e4?.message || e4}`)
      }
    }

    // 换衣 / 躲雨（2026-12-03 补）
    if (!busy && (dec?.decide?.kind === 'clothes' || dec?.decide?.kind === 'indoor')) {
      try {
        const done = await actOnDecision(dec, { callMcpTool, log, now, worldNow: decideText, imDir })
        if (done) {
          markDoing(wake, dec.decide.kind, now)
          // 2026-12-07 master 定：执行完的回执只记日志，不再当成通知弹出来。
          log(`自主执行：${done}`)
          did += 1
        }
      } catch (e5) {
        log(`换衣/躲雨执行失败：${e5?.message || e5}`)
      }
    }
    return did
  }

  return { homeChores, bodyCare }
}
