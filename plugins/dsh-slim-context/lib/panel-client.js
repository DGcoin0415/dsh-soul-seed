// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
// 客户端 bundle 是当普通脚本加载的（没有 module 标识），不能出现 import/export，
// 否则渲染器直接 SyntaxError: Cannot use import statement outside a module。
// 这里按 _shared/silent.mjs 的同款实现内联一份（同一条 60 秒内只打一次）。
const __silentSeen = new Map()
function silent(file, err) {
  try {
    const msg = String((err && (err.message || err.stack)) || err || '').slice(0, 200)
    const key = file + '|' + msg
    const now = Date.now()
    const prev = __silentSeen.get(key) || 0
    if (now - prev < 60000) return
    __silentSeen.set(key, now)
    console.error('[silent] ' + file + ' :: ' + msg)
  } catch {}
}

/**
 * dsh-slim-context — 客户端滑条（conversation.composer.dock）
 *
 * 就一条：已省 X tok · 命中 Y% · 恢复 Z 次
 * 数据每 5 秒从宿主 /api/slim-panel/stats 拉一次；拿不到对应项显示 --。
 * 每段都自带兜底：一个数解析失败只影响那一段，不拖垮整条 strip。
 */
if (typeof window !== 'undefined' && window.__ModuleLoader__ && typeof window.__ModuleLoader__.load === 'function') {
  window.__ModuleLoader__.load({
    id: 'dsh-slim-context',
    factory: (require) => {
      var module = { exports: {} }
      var exports = module.exports
      Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

      let React = null
      try {
        const seed = require('react')
        React = seed && seed.default ? seed.default : seed
      } catch (err) {
        React = null
      }

      const SLOT = 'conversation.composer.dock'
      const PLUGIN_ID = 'dsh-slim-context'
      const STATS_PATHS = ['api/slim-panel/stats', '/api/slim-panel/stats']
      const POLL_MS = 5000

      /** 尽量拿「当前会话 id」：拿不到就返回空，退回服务端自己猜。 */
      function currentSessionId() {
        try {
          const boot = window.__DSH_BOOT__
          if (boot && typeof boot === 'object') {
            const cand =
              boot.sessionId ||
              (boot.session && (boot.session.id || boot.session.sessionId)) ||
              (boot.state && boot.state.sessionId) ||
              boot.initialSessionId
            if (cand) return String(cand)
          }
          const hash = String(window.location && window.location.hash || '')
          const mh = hash.match(/session[-/]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i)
          if (mh) return mh[1]
          const q = new URLSearchParams(String(window.location && window.location.search || '')).get('session')
          if (q) return q
        } catch (err) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/panel-client.js", err) }
        return ''
      }

      function fmtTokens(v) {
        const n = Number(v)
        if (!Number.isFinite(n) || n < 0) return '--'
        if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M'
        if (n >= 1000) return (n / 1000).toFixed(1) + 'k'
        return String(Math.round(n))
      }

      function fmtPercent(v) {
        const n = Number(v)
        if (!Number.isFinite(n) || n < 0) return '--'
        return Math.round(n) + '%'
      }

      function fmtCount(v) {
        const n = Number(v)
        if (!Number.isFinite(n) || n < 0) return '--'
        return String(Math.floor(n))
      }

      function fmtSigned(v) {
        const n = Number(v)
        if (!Number.isFinite(n)) return '--'
        const r = Math.round(n * 10) / 10
        return (r > 0 ? '+' : '') + r
      }

      function useStats() {
        const [stats, setStats] = React.useState(null)
        React.useEffect(function () {
          let alive = true
          let timer = null
          const load = async function () {
            const sid = currentSessionId()
            for (let i = 0; i < STATS_PATHS.length; i += 1) {
              try {
                const base = STATS_PATHS[i]
                const url = sid
                  ? base + (base.indexOf('?') >= 0 ? '&' : '?') + 'session=' + encodeURIComponent(sid)
                  : base
                const res = await fetch(url, { cache: 'no-store' })
                if (!res || !res.ok) continue
                const data = await res.json()
                if (alive && data && typeof data === 'object') setStats(data)
                return
              } catch (err) {
                // 换下一条路径；两条都不行就当没数据，保持 --。
              }
            }
          }
          load()
          timer = setInterval(load, POLL_MS)
          return function () {
            alive = false
            if (timer) clearInterval(timer)
          }
        }, [])
        return stats
      }

      function Strip() {
        const stats = useStats()
        const item = {
          display: 'inline-flex',
          alignItems: 'center',
          gap: '4px',
          marginRight: '12px',
          whiteSpace: 'nowrap',
        }
        const num = {
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          fontWeight: 600,
          fontVariantNumeric: 'tabular-nums',
        }
        const wrap = {
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          padding: '3px 10px 4px',
          fontSize: '11px',
          lineHeight: 1.5,
          opacity: 0.72,
          userSelect: 'none',
        }
        const dim = { opacity: 0.75 }
        return React.createElement(
          'div',
          { style: wrap, title: 'slim-context 面板（只看当前会话）：已省 token / 估算误差 / 缓存命中率 / 原文恢复次数' },
          React.createElement('span', { style: Object.assign({}, item, dim) }, 'slim'),
          React.createElement(
            'span',
            {
              style: item,
              title: stats && stats.sessionSuffix
                ? '会话 ' + stats.sessionSuffix + '：本会话累计省下的 token'
                : '本会话累计省下的 token',
            },
            '已省 ',
            React.createElement('b', { style: num }, fmtTokens(stats && stats.savedTokens)),
            ' tok'
          ),
          React.createElement(
            'span',
            { style: item, title: '估算的裁后百分比和真实值差多少点：正数=实际比估算高' },
            '误差 ',
            React.createElement('b', { style: num }, fmtSigned(stats && stats.accuracy && stats.accuracy.lastErr != null ? stats.accuracy.lastErr : (stats && stats.accuracy && stats.accuracy.meanErr))),
            ' 点',
            React.createElement('span', { style: dim }, stats && stats.accuracy && stats.accuracy.samples ? '（' + stats.accuracy.samples + '）' : '')
          ),
          React.createElement(
            'span',
            { style: item },
            '命中 ',
            React.createElement('b', { style: num }, fmtPercent(stats && stats.hitRate)),
            ''
          ),
          React.createElement(
            'span',
            { style: item },
            '恢复 ',
            React.createElement('b', { style: num }, fmtCount(stats && stats.retrieves)),
            ' 次'
          )
        )
      }

      function apply(ctx) {
        try {
          if (!React) return
          if (!ctx || !ctx.slots || typeof ctx.slots.inject !== 'function') return
          ctx.slots.inject(SLOT, function () {
            try {
              return ctx.slots.register(
                { name: SLOT, id: 'slim-context-panel', order: 85 },
                function () {
                  return React.createElement(Strip)
                }
              )
            } catch (err) {
              return undefined
            }
          })
        } catch (err) {
          // 客户端注册失败只影响这条 strip，不影响 DSH 本体。
        }
      }

      exports.inject = ['slots']
      exports.name = PLUGIN_ID
      exports.apply = apply
      return module.exports
    },
  })
}
