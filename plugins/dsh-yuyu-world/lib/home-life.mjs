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

    // 在家闲着就轮着做件「不出门的事」（2026-12-05 master 定）：
    // 读书读一段、听广播、泡茶、打扫、整理、伸展、泡脚、看窗外、剪指甲都算；
    // 做完一件接着挑下一件，别做完一个就发呆。10 分钟最多一件，同一件 2 小时内不重复。
    // 23:00–08:00 不做（睡觉时段）。
    const bjHLife = Number(new Date(now + 8 * 3600e3).getUTCHours())
    if (!busy && /你在：家/.test(decideText) && bjHLife >= 8 && bjHLife < 23) {
      try {
        const lastAt = Number(wake.lastLifeAt || 0)
        if (now - lastAt >= 10 * 60_000) {
          const recent = wake.lifeRecent && typeof wake.lifeRecent === 'object' ? wake.lifeRecent : {}
          const fresh = (id) => !(recent[id] && now - Number(recent[id]) < 2 * 3600_000)
          const opts = [
            ['clean', '打扫'], ['tidy', '整理东西'], ['stretch', '伸展'], ['foot-soak', '泡脚'],
            ['tea', '泡杯茶'], ['radio', '听广播'], ['window', '看窗外'], ['trim-nails', '剪指甲'],
            // 2026-12-05 master 定：不行就躺一会儿——打盹、歇着也算
            ['nap', '打个盹'], ['rest', '歇一会儿'],
          ]
          // 读书（2026-12-05 修：读到一半被打断就换书 → 先续读「读到一半」的那本，
          // 其次没读过的，最后读完了从头再来）
          const books = []
          for (const ln of String(decideText).split(/\n/)) {
            const m = ln.match(/read-([a-z0-9-]+)/)
            if (!m) continue
            const id = `read-${m[1]}`
            if (books.some((b) => b.id === id)) continue
            const reading = /读到第\s*\d+\s*\/\s*\d+\s*段/.test(ln) && !/读完了/.test(ln)
            const done = /读完了/.test(ln)
            books.push({ id, reading, done })
          }
          const readingBook = books.find((b) => b.reading)
          const freshBook = books.find((b) => !b.done && fresh(b.id))
          let pick = null
          if (readingBook) pick = [readingBook.id, '续读一段书']
          else if (freshBook) pick = [freshBook.id, '读一段书']
          else pick = opts.find(([id]) => fresh(id)) || null
          if (pick && String(decideText).includes(pick[0])) {
            await callMcpTool('world_do', { id: pick[0] })
            recent[pick[0]] = now
            wake.lifeRecent = recent
            wake.lastLifeAt = now
            saveWake(wake)
            log(`生活：${pick[1]}（接着挑下一件）`)
            did += 1
          }
        }
      } catch (eL) {
        log(`生活杂项失败：${eL?.message || eL}`)
      }
    }

    // 给主人盒子（2026-12-04 补）：在家、能放、今天没放过 → 放一样
    if (!busy && /你在：家/.test(decideText) && bjHLife >= 8 && bjHLife < 23 && /给主人的盒子/.test(decideText) && String(wake.lastLoveDay || '') !== String(bjDateKey(now))) {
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
