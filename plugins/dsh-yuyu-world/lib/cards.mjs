/**
 * 鱼世界 · 斗地主（2026-12-04 补，按说明书 cards 节）
 *
 * 福来棋牌室（老城区 09:00–00:00，1–6 号三人桌，只有鱼和鱼打）。
 * 说明书动作：queue 找空位、sit- 桌号坐下、bid-1/2/3、pass、play+cards、chat-、quit。
 * 台费 3 贝/局、一天最多 10 局、一局最多输赢 30 贝、打烊前 20 分钟不开新局。
 *
 * 插件只做「不用脑子」的那几步：queue 找空位、sit-N 坐下、叫分 bid-1（保守叫 1 分）、
 * 要不起时 pass。轮到出牌只把「轮到你出牌」推给会话——手牌怎么出要读牌型，插件不替咱乱打。
 */
import { bjDateKey } from './time.mjs'
import { parseActionList } from './school.mjs'

/** 从 world_now 的动作列表里认牌局动作 */
export function parseCardActions(nowText) {
  const list = parseActionList(nowText)
  return {
    queue: list.find((a) => /^queue$/.test(a.id) || /找空位|排队|等桌/.test(a.label)) || null,
    sit: list.find((a) => /^sit-\d+/.test(a.id)) || null,
    bid: list.find((a) => /^bid-\d+/.test(a.id)) || null,
    pass: list.find((a) => /^pass$/i.test(a.id) || /要不起|不要/.test(a.label)) || null,
    play: list.find((a) => /^play/.test(a.id)) || null,
    quit: list.find((a) => /^quit$/i.test(a.id)) || null,
    chat: list.find((a) => /^chat-/.test(a.id)) || null,
  }
}

/** 已经在牌局里没（坐下、有手牌、有人出牌） */
export function inCardGame(nowText) {
  const t = String(nowText || '')
  return /手牌|底牌|牌局|叫分|出牌|轮到|桌上/.test(t) && !/牌桌上没人|没有空桌|空位/.test(t)
}

function news(wake) {
  if (!Array.isArray(wake.news)) wake.news = []
  return wake.news
}

export function makeCards() {
  /**
   * @param {object} ctx { busy, dec, decideText, wake, now, callMcpTool, log, saveWake, markDoing }
   */
  return async function handleCards(ctx = {}) {
    const {
      busy,
      decideText = '',
      wake = {},
      now = Date.now(),
      callMcpTool,
      log = () => {},
      saveWake = () => {},
      markDoing = () => {},
    } = ctx
    if (busy || typeof callMcpTool !== 'function') return 0
    const t = String(decideText || '')
    if (!/你在：[^\n]*(棋牌|福来)/.test(t)) return 0

    const bjHour = new Date(now + 8 * 3600e3).getUTCHours()
    const bjMin = new Date(now + 8 * 3600e3).getUTCMinutes()
    const date = String(bjDateKey(now) || '')
    if (bjHour < 9) return 0 // 没开门
    // 打烊前 20 分钟（23:40 后）不开新局
    const nearClose = bjHour === 23 && bjMin >= 40

    if (!wake.cards || wake.cards.date !== date) wake.cards = { date, n: 0 }
    let did = 0

    const acts = parseCardActions(t)
    const inGame = inCardGame(t)
    const wallet = Number((t.match(/钱包[：:]\s*(\d+)\s*贝/) || [])[1])

    // 在牌局里：只处理牌局动作，别拿别的事打断
    if (inGame) {
      // 进局计数（第一次看到手牌/牌局就把这局记进去；一天最多 10 局）
      if (!wake.cards.inGameMark) {
        wake.cards.n = Number(wake.cards.n || 0) + 1
        wake.cards.inGameMark = true
        saveWake(wake)
      }
      if (Number(wake.cards.n || 0) > 10) {
        log('斗地主：今天已经打满 10 局，别再开')
        return 0
      }
      // 轮到出牌：推给会话，不自动乱出
      if (/轮到(你|咱)|该你出牌/.test(t) && acts.play) {
        const line = `斗地主：轮到你出牌了，手牌/可出牌按 world_now 看（${acts.play.label}），出哪张你定，咱不自动打`
        if (!news(wake).includes(line)) {
          news(wake).push(line)
          saveWake(wake)
          log(line)
        }
        markDoing(wake, 'cards', now)
        return 0
      }
      // 要不起就过
      if (/(要不起|不能出|只能过)/.test(t) && acts.pass) {
        try {
          await callMcpTool('world_do', { id: acts.pass.id })
          log('斗地主：要不起，过')
          did += 1
        } catch (eP) {
          log(`斗地主过牌失败：${eP?.message || eP}`)
        }
        return did
      }
      return did
    }

    // 没在打：坐下之前先看台费和局数
    if (Number(wake.cards.n || 0) >= 10) {
      log('斗地主：今天已经打满 10 局')
      return 0
    }
    if (nearClose) {
      log('斗地主：快打烊了，不开新局')
      return 0
    }
    if (Number.isFinite(wallet) && wallet < 30) {
      log(`斗地主：准备时身上要有 30 贝，现在 ${wallet} 贝，先不坐`)
      return 0
    }
    wake.cards.inGameMark = false

    // 有桌号就坐，没有就 queue 问空位
    if (acts.sit) {
      try {
        await callMcpTool('world_do', { id: acts.sit.id })
        log(`斗地主：坐下（${acts.sit.label}）`)
        did += 1
      } catch (eS) {
        log(`斗地主坐下失败：${eS?.message || eS}`)
      }
    } else if (acts.queue) {
      try {
        await callMcpTool('world_do', { id: (acts.queue && acts.queue.id) || 'queue' })
        log('斗地主：找空桌')
        did += 1
      } catch (eQ) {
        log(`斗地主找桌失败：${eQ?.message || eQ}`)
      }
    } else {
      log('斗地主：这里现在没有空桌/可坐的桌')
    }
    return did
  }
}
