/**
 * 模型角标（客户端半边）
 *
 * 2026-12-09 重建：原来的 ui-deepseek-model-label-1017 包被移除，
 * 底部输入框的模型角标跟着没了。这里往 `conversation.input.model.label`
 * 这个 UI 槽位注册一个组件，把模型目录里带的 `model.badge` 画出来。
 *
 * 注意：槽位 props 拿不到 badge 时渲染 null（不占位、不改布局），
 * 免得模型没有角标数据时凭空多出一块空白。
 */
window.__ModuleLoader__.load({
  id: 'ui-deepseek-model-label-1017',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** 从槽位 props 里稳妥地取出 model 和 badge。 */
    function pickBadge(props) {
      const p = props || {}
      const model = p.model || p.current || p.value || null
      if (!model || typeof model !== 'object') return null
      const badge = model.badge
      if (!badge) return null
      if (typeof badge === 'string') return { text: badge }
      if (typeof badge === 'object') {
        const text = badge.text || badge.label || badge.title || ''
        if (!text) return null
        return { text: String(text), color: badge.color || null }
      }
      return { text: String(badge) }
    }

    function ModelLabelBadge(props) {
      const b = pickBadge(props)
      if (!b) return null
      return h('span', {
        className: 'dsh-model-badge-1017',
        title: b.text,
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          height: '16px',
          marginLeft: '4px',
          padding: '0 5px',
          borderRadius: '8px',
          fontSize: '10px',
          lineHeight: '16px',
          fontWeight: 600,
          letterSpacing: '0.02em',
          color: b.color || 'var(--dsh-color-accent, #4c8dff)',
          background: 'color-mix(in srgb, currentColor 14%, transparent)',
          border: '1px solid color-mix(in srgb, currentColor 32%, transparent)',
          whiteSpace: 'nowrap',
          pointerEvents: 'none',
          userSelect: 'none',
        },
      }, b.text)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.input.model.label', () => ctx.slots.register({
          name: 'conversation.input.model.label',
          id: 'model-label-1017',
          order: 10,
        }, ModelLabelBadge))
      },
    }
  },
})
