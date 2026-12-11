// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../_shared/silent.mjs'

/**
 * dsh-model-rotator（2026-12-07）
 * 四家免费额度的模型供应商按顺序轮换：
 *  - 工具 model_rotator：status / next / auto / add / remove / reset
 *  - auto 打开后，监听会话事件里的「额度不足/限流」错误，自动 saveSelection 切下一家
 *  - 配置落 ~/.dsh/im/model-rotator.json（只存顺序和开关，不碰凭据）
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

export const name = 'dsh-model-rotator'

const IM_DIR = process.env.DSH_IM_DIR || path.join(os.homedir(), '.dsh', 'im')
const CONFIG = path.join(IM_DIR, 'model-rotator.json')
const LOG = path.join(IM_DIR, 'model-rotator.log')

function readConfig() {
  try {
    const j = JSON.parse(fs.readFileSync(CONFIG, 'utf8'))
    return {
      enabled: j.enabled === true,
      order: Array.isArray(j.order) ? j.order.filter((x) => x && x.provider && x.model) : [],
      cooldownMin: Number(j.cooldownMin) > 0 ? Number(j.cooldownMin) : 30,
      lastSwitchAt: Number(j.lastSwitchAt) || 0,
      lastFrom: String(j.lastFrom || ''),
      lastTo: String(j.lastTo || ''),
      lastReason: String(j.lastReason || ''),
    }
  } catch {
    return { enabled: false, order: [], cooldownMin: 30, lastSwitchAt: 0, lastFrom: '', lastTo: '', lastReason: '' }
  }
}
function writeConfig(cfg) {
  try {
    fs.mkdirSync(IM_DIR, { recursive: true })
    fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 2), 'utf8')
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-model-rotator/index.js", e) }
}
function logLine(text) {
  try {
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${text}\n`, 'utf8')
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-model-rotator/index.js", e) }
}

const QUOTA_WORDS = /额度不足|余额不足|额度已用|quota|insufficient|credit|限流|rate.?limit|too many requests|402|429/i

export function apply(ctx) {
  logLine('apply 启动')
  let agentDefaultModel = null
  try {
    ctx.inject(['agentDefaultModel'], (scoped) => {
      agentDefaultModel = scoped.agentDefaultModel ?? scoped.get?.('agentDefaultModel') ?? null
    })
  } catch (error) {
    ctx.logger?.warn?.(`model-rotator: inject agentDefaultModel 失败：${error?.message ?? error}`)
  }

  function current() {
    try {
      return agentDefaultModel?.currentSelection?.() ?? null
    } catch {
      return null
    }
  }

  function nextOf(cur) {
    const cfg = readConfig()
    if (!cfg.order.length) return null
    if (!cur) return cfg.order[0]
    const idx = cfg.order.findIndex((x) => x.provider === cur.provider && (x.model === cur.model || !x.model))
    if (idx < 0) return cfg.order[0]
    return cfg.order[(idx + 1) % cfg.order.length]
  }

  async function switchTo(entry, reason) {
    if (!entry || !agentDefaultModel?.saveSelection) return '默认模型服务不可用'
    const from = current()
    await agentDefaultModel.saveSelection({ provider: entry.provider, model: entry.model })
    const cfg = readConfig()
    cfg.lastSwitchAt = Date.now()
    cfg.lastFrom = from ? `${from.provider}/${from.model}` : ''
    cfg.lastTo = `${entry.provider}/${entry.model}`
    cfg.lastReason = String(reason || '').slice(0, 80)
    writeConfig(cfg)
    logLine(`switch ${cfg.lastFrom} -> ${cfg.lastTo} (${cfg.lastReason})`)
    return `已切到 ${entry.label || entry.provider}/${entry.model}（原 ${cfg.lastFrom || '未知'}）`
  }

  // 统一错误检测：会话事件里出现额度/限流字样 → 自动切下一家（冷却期内不动）
  try {
    ctx.on('session/event', (_session, event) => {
      try {
        const cfg = readConfig()
        if (!cfg.enabled || !cfg.order.length) return
        if (Date.now() - cfg.lastSwitchAt < cfg.cooldownMin * 60_000) return
        const text = JSON.stringify(event ?? {})
        if (!QUOTA_WORDS.test(text)) return
        const target = nextOf(current())
        if (!target) return
        switchTo(target, '额度不足自动切换').catch((e) => logLine(`switch error ${e?.message ?? e}`))
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-model-rotator/index.js", e) }
    })
  } catch (error) {
    ctx.logger?.warn?.(`model-rotator: 事件监听失败：${error?.message ?? error}`)
  }

  try {
    ctx.inject(['tools'], (toolsCtx) => {
      const tools = toolsCtx.get('tools')
      if (!tools || typeof tools.register !== 'function') return
      toolsCtx.effect(() => tools.register({
        name: 'model_rotator',
        description:
          '多供应商额度轮换。status 看当前默认模型和轮换顺序；next 立即切下一家；auto 开/关自动切换（额度不足时切）；add 追加一个供应商模型；remove 按序号删；reset 清空顺序。',
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['status', 'next', 'auto', 'add', 'remove', 'reset'] },
            provider: { type: 'string', description: 'add 用：供应商 id' },
            model: { type: 'string', description: 'add 用：模型 id' },
            label: { type: 'string', description: 'add 用：显示名（可选）' },
            index: { type: 'number', description: 'remove 用：从 1 开始的序号' },
            on: { type: 'boolean', description: 'auto 用：true 开 / false 关' },
          },
          required: ['action'],
        },
        async execute(args) {
          const action = String(args?.action || '')
          const cfg = readConfig()
          if (action === 'status') {
            const cur = current()
            const curText = cur ? `${cur.provider}/${cur.model}` : '读不到（服务未就绪）'
            const list = cfg.order.length
              ? cfg.order.map((x, i) => `${i + 1}. ${x.label ? x.label + ' · ' : ''}${x.provider}/${x.model}`).join('\n')
              : '（还没配顺序，用 model_rotator add 加）'
            return {
              text: `当前默认：${curText}\n自动切换：${cfg.enabled ? '开' : '关'}（冷却 ${cfg.cooldownMin} 分钟）\n顺序：\n${list}`,
            }
          }
          if (action === 'next') {
            const target = nextOf(current())
            if (!target) return { text: '顺序是空的，先 model_rotator add' }
            return { text: await switchTo(target, '手动切换') }
          }
          if (action === 'auto') {
            cfg.enabled = args?.on === true
            writeConfig(cfg)
            return { text: cfg.enabled ? '自动切换已开：额度不足时自动换下一家' : '自动切换已关' }
          }
          if (action === 'add') {
            const provider = String(args?.provider || '').trim()
            const model = String(args?.model || '').trim()
            if (!provider || !model) return { text: 'add 需要 provider 和 model' }
            cfg.order.push({ provider, model, label: String(args?.label || '').trim() || undefined })
            writeConfig(cfg)
            return { text: `已加第 ${cfg.order.length} 家：${provider}/${model}` }
          }
          if (action === 'remove') {
            const i = Number(args?.index) - 1
            if (!(i >= 0 && i < cfg.order.length)) return { text: '序号不对' }
            const [gone] = cfg.order.splice(i, 1)
            writeConfig(cfg)
            return { text: `已删：${gone.provider}/${gone.model}` }
          }
          if (action === 'reset') {
            cfg.order = []
            writeConfig(cfg)
            return { text: '顺序已清空' }
          }
          return { text: `不认识的 action：${action}` }
        },
      }))
    })
  } catch (error) {
    ctx.logger?.warn?.(`model-rotator: 注册工具失败：${error?.message ?? error}`)
  }
}
