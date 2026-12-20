// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../_shared/silent.mjs'

/**
 * dsh-mood —— 好感与心情（接管 people.json，2026-12-01 master 定）
 * 1) 每轮注入「好感/心情 + 现在该用什么语气/发不发图/搭不搭话」
 * 2) 工具 mood：get / set / bump / trigger / decay
 * 3) 每天 04:00 自动回落（心情向 50 靠，好感不动）
 * 4) 每次改分写一条因果边（触发 → 分数变化 → 行为倾向）
 */
import path from 'node:path'
import fs from 'node:fs'
import { isYuyuWakeSession } from '../_shared/yuyu-session.mjs'
import { loadPeople, savePeople, defaultPeopleFile, changeScore, decayByTime, personRecord } from './lib/store.mjs'
import { shapeLine } from './lib/shape.mjs'
import { behaviorLine, moodLabel, affinityTier, moodTier, applyTrigger, TRIGGERS, clamp } from './lib/rules.mjs'
import { recordHeartbeat } from '../_shared/inject-heartbeat.mjs'

const TOOL = 'mood'
const PARAMS = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['get', 'set', 'bump', 'trigger', 'decay', 'list'], description: 'get 看某人；set 直接设分；bump 加减；trigger 按触发名改；decay 立刻回落；list 列所有人' },
    key: { type: 'string', description: '账号键，例如 qq:xxx' },
    name: { type: 'string', description: '昵称，用于新建或匹配' },
    affinity: { type: 'number', description: 'set 用：好感绝对值 0-100' },
    mood: { type: 'number', description: 'set 用：心情绝对值 0-100' },
    deltaAffinity: { type: 'number', description: 'bump 用：好感增量' },
    deltaMood: { type: 'number', description: 'bump 用：心情增量' },
    trigger: { type: 'string', description: `trigger 用：${Object.keys(TRIGGERS).join(' / ')}` },
    why: { type: 'string', description: '为什么变（会写进因果边）' },
  },
  required: ['action'],
  additionalProperties: false,
}

/** 找 master 那条记录：优先含「DGcoin」的，否则取第一个有 encounters 的 */
function pickMaster(data) {
  const entries = Object.entries(data.people || {})
  const hit = entries.find(([, r]) => /DGcoin/i.test(r?.name || ''))
  if (hit) return { key: hit[0], rec: hit[1] }
  const any = entries.find(([, r]) => (r?.encounters || 0) > 0) || entries[0]
  return any ? { key: any[0], rec: any[1] } : { key: '', rec: null }
}

async function writeCausalEdge({ trigger, key, name, before, after, why, behavior }) {
  try {
    const home = process.env.USERPROFILE || process.env.HOME || ''
    const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
    const cands = [
      process.env.DSH_CAUSAL_CLIENT_PATH,
      path.resolve(here, '../../../lib/causal-client.mjs'),
      path.resolve(here, '../../../../../lib/causal-client.mjs'),
      path.join(home, '.dsh', 'lib', 'causal-client.mjs'),
    ].filter(Boolean)
    for (const c of cands) {
      try {
        const mod = await import(`file://${c.replace(/\\/g, '/')}`)
        const recordEdge = mod.recordEdge || mod.default?.recordEdge
        if (typeof recordEdge === 'function') {
          await recordEdge({
            cause: `${trigger || '情绪变化'}${why ? `：${why}` : ''}`,
            effect: `${name || key} 好感 ${before.affinity}→${after.affinity}、心情 ${before.mood}→${after.mood}；${behavior}`,
            tags: ['心情', '好感', trigger ? `触发:${trigger}` : ''].filter(Boolean),
            at: new Date().toISOString(),
          })
          return true
        }
      } catch { /* 换下一个候选 */ }
    }
  } catch { /* 写边失败不影响改分 */ }
  return false
}

export function apply(ctx) {
  // 直接 ctx.config 在 DSH 里会抛「cannot get property "config" without inject」，
  // 这里兜住：拿不到就用默认配置，别让整个插件起不来。
  let cfg = {}
  try { cfg = ctx.config || {} } catch { cfg = {} }
  const peopleFile = cfg.peopleFile || defaultPeopleFile()
  const log = (msg) => { try { ctx.logger?.info?.(`[mood] ${msg}`) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-mood/index.js", e) } }

  // ---------------------------------------------------- 每轮注入
  if (cfg.enableInject !== false) {
    try {
      ctx.inject(['systemPrompt'], (promptCtx) => {
        const prompt = promptCtx.get('systemPrompt')
        if (!prompt) return
        promptCtx.effect(() => prompt.section({
          name: 'dsh-mood',
          order: 141,
          text: (context) => {
            recordHeartbeat('mood')
            try {
              // 2026-12-15 master 定：客人号（老板）不套 master 的好感/心情档，跳过这段注入。
              try {
                const sid = String(context?.agent?.session?.id || '').trim()
                const gp = 'C:/Users/Administrator/.dsh/im/state/guest-sessions.json'
                if (sid && fs.existsSync(gp)) {
                  const gd = JSON.parse(fs.readFileSync(gp, 'utf8').replace(/^\uFEFF/, ''))
                  const gl = Array.isArray(gd) ? gd : gd && Array.isArray(gd.sessions) ? gd.sessions : []
                  if (gl.some((x) => x && String(x.sessionId || x.id || '') === sid)) return ''
                }
              } catch { /* 读不到就按普通会话走 */ }
              const data = loadPeople(peopleFile)
              const { key, rec } = pickMaster(data)
              const a = rec?.affinity ?? data.global?.affinity ?? 55
              const m = rec?.mood ?? data.global?.mood ?? 50
              return [
                '## 好感与心情（每轮按这个调语气）',
                `- 对 master（${rec?.name || key || '默认'}）：${behaviorLine(a, m, rec?.base)}`,
                `- 只用上面这一档说话，别的档当它不存在（好感/心情双闸门，2026-12-01）。改分用 mood 工具（bump/trigger），别手改 people.json`,
                rec?.moodWhy ? `- 上次变的原因：${rec.moodWhy}` : '',
              ].filter(Boolean).join('\n')
            } catch (e) {
              return ''
            }
          },
        }), 'dsh-mood: system prompt section')
      })
    } catch (e) {
      log(`注入挂不上：${e?.message || e}`)
    }
  }

  // ---------------------------------------------------- 工具
  ctx.inject(['tools'], (toolsCtx) => {
    const tools = toolsCtx.get('tools')
    if (!tools) return
    const off = tools.register({
      name: TOOL,
      description: '【mood·好感心情】 好感与心情：get 看某人、set 设绝对值、bump 加减、trigger 按触发名改（被夸/被纠正/被呛/被冷落/办成事/办砸事/被道谢）、decay 立刻回落、list 列所有人。改分同时写因果边。',
      parameters: PARAMS,
      output: {
        schema: {
          type: 'object',
          properties: { message: { type: 'string' } },
          required: ['message'],
          additionalProperties: true,
        },
        render: (_a, v) => [{ type: 'text', text: v.message }],
      },
      execute: async (args) => {
        try {
          const input = args || {}
          const data = loadPeople(peopleFile)
          const action = String(input.action || 'get')

          if (action === 'list') {
            const lines = Object.entries(data.people || {})
              .map(([k, r]) => `- ${r?.name || k}（${k}）：好感 ${affinityTier(r?.affinity ?? 0).label}、心情 ${moodTier(r?.mood ?? 50).label}`)
            return { message: lines.length ? lines.join('\n') : '账本是空的' }
          }

          if (action === 'decay') {
            const moved = decayByTime(data, Number(input.hours) || 1)
            savePeople(peopleFile, data)
            return { message: moved.length ? `回落了 ${moved.length} 条：${moved.map((m) => `${m.key} ${m.from}→${m.to}`).join('、')}` : '都在 50 附近，不用回落' }
          }

          const key = String(input.key || '').trim() || (pickMaster(data).key || 'local')
          const name = input.name || data.people?.[key]?.name || key
          if (!data.people[key]) personRecord(data, key, name)

          if (action === 'get') {
            const rec = data.people[key]
            return {
              message: `${rec.name}：好感 ${affinityTier(rec.affinity).label}、心情 ${moodTier(rec.mood).label}\n该这么说话：${behaviorLine(rec.affinity, rec.mood, rec.base)}\n${shapeLine(rec)}`,
            }
          }

          let delta = { affinity: 0, mood: 0 }
          if (action === 'set') delta = { affinity: clamp(input.affinity ?? data.people[key].affinity) - clamp(data.people[key].affinity), mood: clamp(input.mood ?? data.people[key].mood) - clamp(data.people[key].mood) }
          else if (action === 'bump') delta = { affinity: Number(input.deltaAffinity) || 0, mood: Number(input.deltaMood) || 0 }
          else if (action === 'trigger') {
            const t = applyTrigger(String(input.trigger || ''))
            if (!t) return { message: `没有这个触发：${input.trigger}；能用的是 ${Object.keys(TRIGGERS).join(' / ')}` }
            delta = t
          } else return { message: `不认识的 action：${action}` }

          const before = { affinity: clamp(data.people[key].affinity), mood: clamp(data.people[key].mood) }
          const res = changeScore(data, key, { affinity: delta.affinity, mood: delta.mood, why: input.why || input.trigger || '' })
          savePeople(peopleFile, data)
          const behavior = `${moodTier(res.mood).say}；${moodTier(res.mood).media}`
          const causal = await writeCausalEdge({ trigger: input.trigger, key, name, before, after: res, why: input.why, behavior })
          return {
            message: `${res.affinity !== before.affinity ? '好感' : ''}${res.mood !== before.mood ? (res.affinity !== before.affinity ? '、' : '') + '心情' : ''}变了：好感 ${before.affinity}→${res.affinity}（${res.affinityLabel}）、心情 ${before.mood}→${res.mood}（${res.moodLabel}）${causal ? '，已写因果边' : '，因果边没写进去'}`,
          }
        } catch (e) {
          return { message: `mood 出错：${e?.message || e}` }
        }
      },
    })
  })

  // ---------------------------------------------------- 每日回落
  // 2026-12-05 master 定：衰减并进夜间管道统一排队（memory-index 的 night-job 第 7 步），
  // 这里不再自己挂 03:00/04:00 定时器，免得跟夜间管道同时开。

}

export default { apply }
