// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * 鱼世界 · 钓鱼补甩（autoRecast）2026-12-03 从 index.js 拆出
 * 命中钓鱼类通知就直接补甩一竿，不经过模型；运行态只在进程内存里。
 * 配置读取器和 callMcpTool 由 index.js 注入。
 */
import { FISHING_KEYWORDS } from './fishing.mjs'
import { appendFishingRecord } from './fish-log.mjs'
import { bjStamp, truncate } from './time.mjs'
import { shouldRecast } from './fishing-guide.mjs'

const AUTO_RECAST_HOUR_MS = 60 * 60_000

export function makeRecast({ readConfig, normalizeAutoRecast, callMcpTool, bootLog }) {
  const autoRecastState = {
    lastAt: 0,
    lastResult: '',
    casts: [],
    seen: [],
  }
  
  function readAutoRecastConfig() {
    try {
      return readConfig().autoRecast
    } catch {
      return normalizeAutoRecast(null)
    }
  }
  
  /** 一条通知算不算钓鱼类。 */
  function isFishingEvent(item) {
    try {
      const text = String(item && item.text != null ? item.text : '')
      return FISHING_KEYWORDS.some((k) => text.includes(k))
    } catch {
      return false
    }
  }
  
  function fishingEventKey(item) {
    return `${String(item?.time || '')}|${String(item?.kind || '')}|${String(item?.text || '')}`
  }
  
  /** 纯提取：这批通知里有哪些钓鱼事件（去重交给调用方）。 */
  function collectFishingHits(items) {
    const list = Array.isArray(items) ? items : []
    const out = []
    for (const it of list) {
      try {
        if (!it || !isFishingEvent(it)) continue
        const key = fishingEventKey(it)
        if (out.some((x) => x.key === key)) continue
        out.push({ key, text: String(it.text || ''), at: String(it.time || '') })
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/recast.mjs", e) }
    }
    return out
  }
  
  /**
   * 弱校验：状态拿得到时，明确不像在钓鱼才拦（睡着 / 在干别的事）。
   * 拿不到状态（state 为 null）一律放行，别把功能卡死。
   */
  function stateAllowsRecast(state, now = Date.now()) {
    if (!state || typeof state !== 'object') return { ok: true, why: 'no-state' }
    try {
      if (state.figure && state.figure.asleep) return { ok: false, why: 'asleep' }
      const doing = state.doing && typeof state.doing === 'object' ? state.doing : null
      if (doing) {
        const until = doing.until ? Date.parse(doing.until) : NaN
        if (Number.isFinite(until) && until > now) {
          const blob = `${doing.id || ''} ${doing.title || ''} ${doing.place || ''} ${doing.text || ''}`
          if (!/钓|鱼/.test(blob)) return { ok: false, why: 'busy-other' }
        }
      }
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/recast.mjs", e) }
    return { ok: true, why: 'ok' }
  }
  
  /** 抛上来的是不是「没饵」这类错误。 */
  function looksNoBait(message) {
    const m = String(message || '')
    if (!m) return false
    return /(没|没有|无|缺|不足|用完|用光|钓完)[^，。；,;]{0,6}(饵|虾)/.test(m) ||
      /(饵|虾)[^，。；,;]{0,6}(用完|用光|没了|不足|不够)/.test(m)
  }
  
  function autoRecastHealth() {
    let cfg = normalizeAutoRecast(null)
    try {
      cfg = readAutoRecastConfig()
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/recast.mjs", e) }
    const lastAt = Number(autoRecastState.lastAt) || 0
    const last = lastAt
      ? `${bjStamp(lastAt)}｜${autoRecastState.lastResult || '（无结果）'}`
      : '还没补甩过'
    const recent = autoRecastState.casts.filter((t) => Number.isFinite(t) && Date.now() - t <= AUTO_RECAST_HOUR_MS).length
    return {
      name: 'autoRecast',
      ok: true,
      detail: `${cfg.enabled ? '开' : '关'}｜上次补甩 ${last}｜近 1 小时 ${recent}/${cfg.maxCastsPerHour} 竿｜饵 ${cfg.baitId}`,
    }
  }
  
  /**
   * 命中钓鱼通知就直接补甩一竿，不经过模型。
   * 任何异常都在这里吞掉，只写一行日志，绝不能让轮询挂掉。
   * 参数都带默认值，自测可以传假事件和假 callTool。
   */
  /** 重置补甩运行态（自测用；插件重启本来就会重置）。 */
  function resetAutoRecastRuntime() {
    autoRecastState.lastAt = 0
    autoRecastState.lastResult = ''
    autoRecastState.casts = []
    autoRecastState.seen = []
  }
  
  async function runAutoRecast({
    items = [],
    state = null,
    now = Date.now(),
    log = bootLog,
    cfg = null,
    callTool = callMcpTool,
  } = {}) {
    try {
      const c = normalizeAutoRecast(cfg || readAutoRecastConfig())
      if (!c.enabled) return { ok: true, action: 'disabled' }
  
      // 只认没处理过的事件，不回放历史
      let hits = collectFishingHits(items)
      if (hits.length) {
        const seen = new Set(autoRecastState.seen)
        hits = hits.filter((h) => !seen.has(h.key))
        for (const h of hits) seen.add(h.key)
        autoRecastState.seen = Array.from(seen).slice(-80)
        // 2026-12-17 master 定：钓鱼记录自动统计——每条新回执先追一行进钓鱼记录表（空竿也记）
        for (const h of hits) {
          try {
            const hText = String(h.text || '')
            // 只认真回执（收竿：/上鱼了），测试里的假文本不落表
            if (!/收竿[:：]|上鱼了|甩出了一竿/.test(hText)) continue
            const r = appendFishingRecord({ text: hText, nowMs: now, stateText: String((state && state.nowText) || ''), key: String(h.key || '') })
            if (r && r.ok && !r.skipped) log('钓鱼记录：自动记了一行')
          } catch (e) { silent('recast/fish-log', e) }
        }
      }
      if (!hits.length) return { ok: true, action: 'no-event' }
  
      // 2026-12-17 修：收竿回执（上鱼/空竿）一到就别等冷却，延后 20 秒补下一竿（master：不要同秒，延 20 秒也行）
      const reelNow = hits.some((h) => /收竿|上鱼|钓到了/.test(String(h.text || h.key || '')))
      // 冷却：两次至少 minGapMs（收竿/上鱼不冷却）
      const lastAt = Number(autoRecastState.lastAt) || 0
      if (!reelNow && lastAt && now - lastAt < c.minGapMs) {
        log(`自动补甩：上次补完才 ${Math.round((now - lastAt) / 1000)} 秒，冷却中，这次跳过`)
        return { ok: true, action: 'cooldown' }
      }
  
      // 一小时内最多 maxCastsPerHour
      const recent = autoRecastState.casts.filter((t) => Number.isFinite(t) && now - t <= AUTO_RECAST_HOUR_MS)
      autoRecastState.casts = recent
      if (recent.length >= c.maxCastsPerHour) {
        log(`自动补甩：一小时已经补了 ${recent.length} 竿，到上限 ${c.maxCastsPerHour}，这次跳过`)
        return { ok: true, action: 'hour-limit' }
      }
  
      const gate = stateAllowsRecast(state, now)
      if (!gate.ok) {
        log(`自动补甩：现在不像在钓鱼（${gate.why}），这次跳过`)
        return { ok: true, action: 'state-skip', why: gate.why }
      }
  
      const trigger = hits[hits.length - 1]
      // 2026-12-09 master 定（照说明书，别生搬硬套）：甩之前先问三件事——
      //   ① 这一竿还在等（说明书：等的时候去做别的事，这一竿就没了）→ 别动；
      //   ② 上次那种饵用完了 → 换剩下最多的一种（以前写死一个 id，用完只会报「需要买」）；
      //   ③ 一天 20 竿、每小时上限。
      let verdict = null
      try {
        const nowTxt = String((state && state.nowText) || '')
        verdict = shouldRecast({
          nowText: nowTxt,
          lastBait: autoRecastState.lastBait || c.baitId,
          castsToday: Number(autoRecastState.castsToday || 0),
          hourCasts: autoRecastState.casts.filter((t) => now - t <= AUTO_RECAST_HOUR_MS).length,
          maxPerHour: c.maxCastsPerHour,
        })
        if (!verdict.cast) {
          log(`自动补甩：这次不甩——${verdict.why}`)
          return { ok: true, action: 'skip', why: verdict.why }
        }
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/recast.mjs", e) }
      const baitUse = (verdict && verdict.baitId) || c.baitId
      // 先记时间和次数：失败也算一次，免得挂了以后每 45 秒重试打爆接口
      autoRecastState.lastAt = now
      autoRecastState.casts.push(now)
      autoRecastState.lastBait = baitUse
      autoRecastState.castsToday = Number(autoRecastState.castsToday || 0) + 1
      try {
        const dly = Number(c.delayAfterReelMs || 0)
        if (reelNow && dly > 0) {
          log(`自动补甩：延后 ${Math.round(dly / 1000)} 秒再甩下一竿`)
          await new Promise((r) => { const t = setTimeout(r, Math.min(dly, 30_000)); if (t && t.unref) t.unref() })
        }
        await callTool('world_do', { id: baitUse })
        autoRecastState.lastResult = `成功（${baitUse}）`
        log(`自动补甩：成功，甩了一竿（${baitUse}，触发「${truncate(trigger.text, 40)}」）`)
        return { ok: true, action: 'cast', baitId: baitUse, trigger: trigger.text }
      } catch (e) {
        const msg = String(e?.message || e)
        if (looksNoBait(msg)) {
          autoRecastState.lastResult = '饵用完，需要买'
          log(`自动补甩：饵用完，需要买（${truncate(msg, 80)}）`)
        } else {
          autoRecastState.lastResult = `失败（${truncate(msg, 60)}）`
          log(`自动补甩：失败，已吞掉（${truncate(msg, 80)}）`)
        }
        return { ok: false, action: 'cast-failed', error: msg }
      }
    } catch (e) {
      try {
        log(`自动补甩：出错，已吞掉（${e?.message || e}）`)
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/recast.mjs", e) }
      return { ok: false, action: 'error', error: String(e?.message || e) }
    }
  }

  return {
    readAutoRecastConfig,
    isFishingEvent,
    fishingEventKey,
    collectFishingHits,
    stateAllowsRecast,
    looksNoBait,
    autoRecastHealth,
    resetAutoRecastRuntime,
    runAutoRecast,
  }
}
