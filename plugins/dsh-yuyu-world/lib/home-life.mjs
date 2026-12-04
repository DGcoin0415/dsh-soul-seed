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
import { actOnDecision } from './act.mjs'
import { bjDateKey } from './time.mjs'

export function makeHomeLife() {
  /** 生活杂项 + 给主人盒子。 */
  async function homeChores(ctx = {}) {
    const { busy, decideText = '', wake = {}, now = Date.now(), callMcpTool, log = () => {}, saveWake = () => {} } = ctx
    let did = 0
    const news = () => {
      if (!Array.isArray(wake.news)) wake.news = []
      return wake.news
    }

    // 生活杂项（2026-12-04 补）：在家闲着做一件家务/休闲，一天每样一次
    if (!busy && /你在：家/.test(decideText)) {
      try {
        const dayL = String(bjDateKey(now) || '')
        const doneL = wake.lifeDone && typeof wake.lifeDone === 'object' ? wake.lifeDone : {}
        const opts = [['clean', '打扫'], ['tidy', '整理东西'], ['stretch', '伸展'], ['foot-soak', '泡脚'], ['tea', '泡杯茶'], ['radio', '听广播'], ['window', '看窗外']]
        const pick = opts.find(([id, name]) => doneL[id] !== dayL && decideText.includes(name))
        if (pick) {
          await callMcpTool('world_do', { id: pick[0] })
          doneL[pick[0]] = dayL
          wake.lifeDone = doneL
          saveWake(wake)
          log(`生活：${pick[1]}`)
          did += 1
        }
      } catch (eL) {
        log(`生活杂项失败：${eL?.message || eL}`)
      }
    }

    // 给主人盒子（2026-12-04 补）：在家、能放、今天没放过 → 放一样
    if (!busy && /你在：家/.test(decideText) && /给主人的盒子/.test(decideText) && String(wake.lastLoveDay || '') !== String(bjDateKey(now))) {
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
      } catch {}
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
          log(`自主执行：${done}`)
          if (!news().some((n) => String(typeof n === 'string' ? n : (n && (n.text || n.title)) || '').includes(done))) {
            news().push(`自主执行：${done}`)
          }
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
