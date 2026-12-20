// dsh-ask-guard：按「最后一条用户消息」的问句类型，在每轮里注入一条对应的硬要求。
// 2026-12-13 master 定：不靠规则页记得住，靠每轮摆在模型眼前。
// 设计：section.text 传函数（每轮求值，见 slim-context index.js:379 的写法），
//      从会话文件里读最后一条 user/message → classifyAsk → 返回一句话。
//      任何异常都返回空串，绝不阻断。
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { hintFor } from './lib/classify.mjs'

export const name = 'dsh-ask-guard'

const HOME = process.env.USERPROFILE || process.env.HOME
const SESS = path.join(HOME, '.dsh', 'sessions')
const SECTION_ORDER = 10250 // 必须带数字 order：缺了会让会话判 corrupt（2026-12-13 事故）

let cache = { key: '', hint: null }

function findSessionFile(sid) {
  if (!sid) return null
  const dirs = fs.readdirSync(SESS, { withFileTypes: true }).filter((d) => d.isDirectory())
  for (const d of dirs) {
    const p = path.join(SESS, d.name, `session-${sid}`)
    if (!fs.existsSync(p)) continue
    for (const f of ['session.v4.jsonl.zstd', 'session.v4.jsonl']) {
      const fp = path.join(p, f)
      if (fs.existsSync(fp)) return fp
    }
  }
  return null
}

function lastUserText(file) {
  let raw = ''
  try {
    const buf = fs.readFileSync(file)
    raw = file.endsWith('.zstd') ? zlib.zstdDecompressSync(buf).toString('utf8') : buf.toString('utf8')
  } catch { return '' }
  const lines = raw.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i]) continue
    let e
    try { e = JSON.parse(lines[i]) } catch { continue }
    if (e?.type !== 'user/message') continue
    const c = e?.data?.message?.content
    if (typeof c === 'string') return c
    if (Array.isArray(c)) return c.map((p) => (p && p.type === 'text' ? p.text || '' : '')).join(' ')
  }
  return ''
}

function hintForSession(sid) {
  try {
    const file = findSessionFile(sid)
    if (!file) return null
    const st = fs.statSync(file)
    const key = `${sid}:${st.mtimeMs}:${st.size}`
    if (cache.key === key) return cache.hint
    const hint = hintFor(lastUserText(file))
    cache = { key, hint }
    return hint
  } catch {
    return null
  }
}

export function apply(ctx) {
  ctx.inject(['systemPrompt'], (guardCtx) => {
    const prompt = guardCtx.get('systemPrompt')
    if (!prompt || typeof prompt.section !== 'function') return
    guardCtx.effect(() =>
      prompt.section({
        name: 'ask-guard',
        order: SECTION_ORDER,
        text: (context) => {
          try {
            const sid = String(context?.agent?.session?.id ?? '')
            if (!sid) return ''
            const hint = hintForSession(sid)
            return hint ? `【本轮先做这个】${hint}` : ''
          } catch {
            return ''
          }
        },
      }),
    )
  })
}
