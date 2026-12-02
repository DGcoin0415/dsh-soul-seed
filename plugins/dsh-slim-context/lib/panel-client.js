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

      function useStats() {
        const [stats, setStats] = React.useState(null)
        React.useEffect(function () {
          let alive = true
          let timer = null
          const load = async function () {
            for (let i = 0; i < STATS_PATHS.length; i += 1) {
              try {
                const res = await fetch(STATS_PATHS[i], { cache: 'no-store' })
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
          { style: wrap, title: 'slim-context 面板：已省 token / 缓存命中率 / 原文恢复次数' },
          React.createElement('span', { style: Object.assign({}, item, dim) }, 'slim'),
          React.createElement(
            'span',
            { style: item },
            '已省 ',
            React.createElement('b', { style: num }, fmtTokens(stats && stats.savedTokens)),
            ' tok'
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
