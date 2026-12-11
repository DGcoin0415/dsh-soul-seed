/**
 * 鱼世界…不对，slim-context · jit 预热（2026-12-05 master 定）
 *
 * 学 Weave 的 jit 预热：占用快到线时（默认正文 85%），趁前缀还热，先用免费模型
 * （天翼 xing4.1-preview，0 成本）把「四节检查点」草稿写好存盘；真到线要压时直接拿草稿，
 * 不用再临场等一次摘要，也不会因为临场摘要而多断一次缓存。
 *
 * 只读本地凭据 ~/.dsh/credentials/teleai.json（key 不在代码里）。
 * 失败一律静默跳过——没草稿就退回原来的规则卡片，绝不影响压缩。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const CRED = path.join(os.homedir(), '.dsh', 'credentials', 'teleai.json')
const DEFAULT_ENDPOINT = 'https://api-maas.teleai.com.cn/v1/chat/completions'
const DEFAULT_MODEL = 'xing4.1-preview'

function readCred() {
  try {
    const c = JSON.parse(fs.readFileSync(CRED, 'utf8'))
    if (!c?.key) return null
    return { key: c.key, endpoint: c.endpoint || DEFAULT_ENDPOINT, model: c.model || DEFAULT_MODEL }
  } catch {
    return null
  }
}

export function draftFile(dir, sessionId) {
  const id = String(sessionId || '').replace(/[^\w-]/g, '').slice(-24) || 'unknown'
  return path.join(dir, `jit-${id}.json`)
}

/** 读草稿；超过 maxAgeMs 当过期。 */
export function readDraft(dir, sessionId, now = Date.now(), maxAgeMs = 30 * 60_000) {
  try {
    const d = JSON.parse(fs.readFileSync(draftFile(dir, sessionId), 'utf8'))
    if (!d || !d.text) return null
    if (now - Number(d.at || 0) > maxAgeMs) return null
    return d
  } catch {
    return null
  }
}

/** 从会话消息里抽「摘要素材」：只留文字，工具输出截短，别把整段原文再发一遍。 */
function buildMaterial(messages = [], maxChars = 12000) {
  const parts = []
  for (const msg of messages) {
    const role = String(msg?.role || '')
    if (!/^(user|assistant|tool)$/.test(role)) continue
    const blocks = Array.isArray(msg?.content) ? msg.content : []
    let text = ''
    for (const b of blocks) if (b && typeof b.text === 'string') text += b.text
    text = text.replace(/\s+/g, ' ').trim()
    if (!text) continue
    const cap = role === 'tool' ? 300 : 1200
    parts.push(`${role}: ${text.slice(0, cap)}`)
  }
  // 从最近往前凑到 maxChars
  const out = []
  let used = 0
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const p = parts[i]
    if (used + p.length > maxChars) break
    out.unshift(p)
    used += p.length
  }
  return out.join('\n')
}

export const SYS_PROMPT = [
  '你是长对话的压缩器。把下面的对话压缩成一份四节检查点，供之后的对话接着干：',
  '## 1 目标（这条会话在做什么，要达成什么）',
  '## 2 约束（用户明确说过的要求、偏好、红线，逐条列，别概括掉数字/开关/否定）',
  '## 3 进度（已经做完的、正在做的、下一步）',
  '## 4 近期原话（最近 3~6 条用户原话，逐字保留，不改写；只收 user 的话，不要收 assistant）',
  '硬性要求：',
  '- 只输出这四节，不要加任何解释、注释、备注、追问或「需确认」「是细化还是调整」这类话；',
  '- 约束要照抄用户的关键动词、数字和否定词（不要/别/必须/至少），不许把否定改成肯定或反过来；',
  '- 拿不准的地方统一写「没说明」，不要猜、不要脑补；',
  '- 中文，不超过 1200 字。',
].join('\n')

// ---- 审计红线（2026-12-05，学 Weave 的 A1：摘要不许丢用户明确提的要求）----
const REQ_RE = /必须|一定要|务必|不要|别|不能|不许|不准|只|至少|最少|最多|不超过|改成|改为|记得|按|用|开关|开启|关闭|全部|都|\d+(?:\.\d+)?\s*(?:%|个|条|秒|分钟|小时|天|元|贝|字|次|班|单|竿)/

/** 从最近若干条用户消息里抽「要求」（按句切，去重，最多 12 条）。 */
export function extractRequirements(messages = [], limit = 12) {
  const out = []
  const seen = new Set()
  const texts = []
  for (const msg of Array.isArray(messages) ? messages : []) {
    if (String(msg?.role || '') !== 'user') continue
    const blocks = Array.isArray(msg?.content) ? msg.content : []
    let t = ''
    for (const b of blocks) if (b && typeof b.text === 'string') t += b.text
    if (t) texts.push(t)
  }
  for (const t of texts.reverse()) {
    for (const raw of String(t).split(/[。！？\n]/)) {
      const s = raw.replace(/\s+/g, ' ').trim()
      if (s.length < 6 || s.length > 120) continue
      if (!REQ_RE.test(s)) continue
      if (seen.has(s)) continue
      seen.add(s)
      out.push(s)
      if (out.length >= limit) return out
    }
  }
  return out
}

/** 检查草稿有没有覆盖每条要求；返回没覆盖的要求列表。锚点：数字+单位 / 去掉指令词后的前 4 字。
 *  2026-12-05 补：极性检查——原要求有否定词、草稿里对应那句却没有（或反过来），也算没覆盖。 */
const NEG_RE = /不要|别|不能|不许|不准|不得|禁止|不用|无需|不|没/
const normText = (s) => String(s || '').replace(/[\s，。；：、！？,.;:!?（）()【】[\]"'“”‘’]/g, '')

export function auditDraft(draft = '', requirements = []) {
  const text = String(draft || '')
  if (!text) return requirements.slice()
  // 2026-12-05 修：查覆盖时先剔掉「## 4 近期原话」那一节——那节是逐字抄的，
  // 抄到原话不算「约束写对了」，否则模型把约束写反、靠抄原话也能蒙混过去。
  const allLines = text.split('\n')
  const lines = []
  let inQuotes = false
  for (const l of allLines) {
    if (/^##\s*4[.\s、]?/.test(l)) { inQuotes = true; continue }
    if (inQuotes && /^##\s*\d/.test(l)) { inQuotes = false; continue }
    if (!inQuotes) lines.push(l)
  }
  const missing = []
  for (const req of requirements) {
    const nReq = normText(req)
    // ① 先找「原话基本在草稿里」的行（去掉标点空白后是子串），这是最可靠的覆盖
    let hitLine = lines.find((l) => normText(l).includes(nReq))
    if (!hitLine) {
      // ② 没原话就退回锚点：数字+单位 / 去掉指令词后的前 4 字
      const nums = req.match(/\d+(?:\.\d+)?\s*(?:%|个|条|秒|分钟|小时|天|元|贝|字|次|班|单|竿)/g) || []
      const anchors = nums.length ? nums : []
      if (!anchors.length) {
        const core = req.replace(/^(?:必须|一定要|务必|不要|别|不能|记得|改成|改为)/, '').trim()
        if (core.length >= 4) anchors.push(core.slice(0, 4))
      }
      if (!anchors.length) continue
      hitLine = lines.find((l) => anchors.some((a) => l.includes(a)))
    }
    if (!hitLine) {
      missing.push(req)
      continue
    }
    // 极性：只查「原要求带否定」的情况——命中句里必须有否定词，否则就是把「不要」写没了/写反了
    if (NEG_RE.test(req) && !NEG_RE.test(hitLine)) missing.push(req)
  }
  return missing
}

export function makeJit({ dir = '', cfg = {}, log = () => {} } = {}) {
  const inflight = new Set()
  let failStreak = 0
  let alerted = false

  /** 失败计数 + 连续 3 次推一条（经 dsh-notify 收件箱，失败不阻塞）。 */
  function fail(message) {
    failStreak += 1
    log(`jit 失败 ${failStreak} 次：${message}`)
    if (failStreak >= 3 && !alerted) {
      alerted = true
      try {
        const outbox = cfg.jitOutboxDir || path.join(cfg.workspace || path.join(os.homedir(), '.dsh', 'im'), '.notify-outbox')
        fs.mkdirSync(outbox, { recursive: true })
        fs.writeFileSync(path.join(outbox, `jit-fail-${Date.now()}.json`), JSON.stringify({
          text: `【slim-context】jit 预热连续失败 ${failStreak} 次，先退回规则卡片；最近一次：${String(message).slice(0, 120)}`,
          source: 'slim-context:jit',
          session: '',
        }), 'utf8')
      } catch { /* 推不出去也不影响压缩 */ }
    }
  }

  function succeed() {
    failStreak = 0
    alerted = false
  }

  function enabled() {
    if (cfg.enableJit !== true) return false
    if (!dir) return false
    if (String(cfg.jitProvider || 'teleai-first') === 'local') return true
    return Boolean(readCred())
  }

  /** 尝试预热；不 await、不抛错。 */
  function maybePrewarm({ sessionId, pctBody = 0, messages = [], watermark = 0, now = Date.now() } = {}) {
    try {
      if (!enabled()) return
      if (Number(pctBody) < Number(cfg.jitTriggerPct || 85)) return
      const fresh = readDraft(dir, sessionId, now, Number(cfg.jitMaxAgeMin || 30) * 60_000)
      if (fresh) return
      if (inflight.has(sessionId)) return
      const material = buildMaterial(messages, Number(cfg.jitMaterialChars) || 12000)
      if (!material) return
      inflight.add(sessionId)
      void (async () => {
        try {
          const provider = String(cfg.jitProvider || 'teleai-first')
          const cred = readCred()
          if (!cred && provider !== 'local') return
          let usedModel = provider === 'local' ? String(cfg.jitLocalModel || 'qwen2.5:1.5b') : (cred ? cred.model : '')
          const baseMessages = (extra = '') => {
            const m = [
              { role: 'system', content: SYS_PROMPT },
              { role: 'user', content: `对话如下：\n${material}` },
            ]
            if (extra) m.push({ role: 'user', content: `【纠错要求，只按它改，不要把这句话抄进草稿】${extra}` })
            return m
          }
          const askTeleai = async (extra = '') => {
            if (!cred) return ''
            const res = await fetch(cred.endpoint, {
              method: 'POST',
              headers: { Authorization: `Bearer ${cred.key}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ model: usedModel || cred.model, messages: baseMessages(extra), max_tokens: Number(cfg.jitMaxTokens) || 2000, stream: false }),
              signal: AbortSignal.timeout(180_000),
            })
            if (!res.ok) {
              fail(`HTTP ${res.status}`)
              return ''
            }
            const data = await res.json()
            return String(data?.choices?.[0]?.message?.content || '').trim()
          }
          const askLocal = async (extra = '') => {
            const model = String(cfg.jitLocalModel || 'qwen2.5:1.5b')
            const endpoint = String(cfg.jitLocalEndpoint || 'http://127.0.0.1:11434/api/chat')
            const res = await fetch(endpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ model, messages: baseMessages(extra), stream: false, options: { num_predict: Number(cfg.jitMaxTokens) || 2000 } }),
              signal: AbortSignal.timeout(180_000),
            })
            if (!res.ok) {
              fail(`本地模型 HTTP ${res.status}`)
              return ''
            }
            const data = await res.json()
            usedModel = model
            return String(data?.message?.content || '').trim()
          }
          const ask = async (extra = '') => {
            if (provider === 'local') return askLocal(extra)
            const t = await askTeleai(extra)
            if (t) return t
            if (provider === 'teleai-first') {
              log('jit：免费模型没成，退回本地模型')
              return askLocal(extra)
            }
            return ''
          }

          // 第 1 版
          let text = await ask('')
          if (!text) {
            fail('没有正文')
            return
          }
          // 审计红线：用户明确提的要求不许丢；丢了就带着缺失清单重生成一次
          const reqs = extractRequirements(messages)
          let missing = auditDraft(text, reqs)
          if (missing.length) {
            log(`jit 审计：漏了 ${missing.length} 条要求，重生成一次`)
            const retry = await ask(`上一版漏了这些要求，必须逐条补上（保留原文用词，不要概括掉数字和否定）：\n- ${missing.join('\n- ')}`)
            if (retry) {
              text = retry
              missing = auditDraft(text, reqs)
            }
          }
          // 还是缺：不硬删，把缺的要求原样挂在草稿末尾，压缩卡片一定带上
          if (missing.length) {
            text += `\n\n## 5 要求核对（原样保留，草稿没覆盖）\n${missing.map((m) => `- ${m}`).join('\n')}`
          }
          fs.mkdirSync(dir, { recursive: true })
          fs.writeFileSync(draftFile(dir, sessionId), JSON.stringify({
            at: Date.now(),
            pct: Math.round(Number(pctBody) || 0),
            model: usedModel || (cred ? cred.model : ''),
            watermark: Number(watermark) || 0,
            audit: { reqs: reqs.length, missing: missing.length },
            text: text.slice(0, Number(cfg.jitDraftChars) || 4000),
          }), 'utf8')
          succeed()
          log(`jit 预热好了（${Math.round(Number(pctBody) || 0)}% · ${text.length} 字 · ${usedModel || (cred ? cred.model : '')} · 水位 ${Number(watermark) || 0} · 要求核对 ${missing.length ? `缺 ${missing.length} 条已补挂` : '过'}）`)
        } catch (e) {
          fail(`异常：${e?.message || e}`)
        } finally {
          inflight.delete(sessionId)
        }
      })()
    } catch (e) {
      log(`jit 预热入口出错：${e?.message || e}`)
    }
  }

  return { maybePrewarm, readDraft: (sid, now = Date.now()) => readDraft(dir, sid, now, Number(cfg.jitMaxAgeMin || 30) * 60_000) }
}
