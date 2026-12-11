// dsh-slim-context · causal-model —— 本地小模型补抽因果边（2026-12-11）
//
// 为什么要它：规则只认「因为/所以/导致」这类连词，口语里很多因果没连词
// （「下雨了，没去公园」），规则抽不到。用本机 ollama 补一刀。
//
// 为什么用 1.5b 而不是 3b（2026-12-11 实测 12 条）：
//   1.5b 抽：召回 8/10，但无因果的会编 2 条
//   3b  抽：召回只有 3/10，不编但太保守
//   1.5b 抽 + 3b 审：召回 2/10，更差
// 所以：1.5b 负责「多抽」，抽出来的一律标 candidate，靠 master 确认升 verified；
// 宁可多几条候选，也不指望小模型自己判对错。
//
// 全部 fail-soft：模型没起、超时、输出不是 JSON，都返回空数组，绝不影响主链路。

const DEFAULT_MODEL = process.env.CAUSAL_MODEL || 'qwen2.5:1.5b'
const BASE = process.env.OLLAMA_BASE || 'http://127.0.0.1:11434'
const MAX_LEN = 80

function clip(s) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
  return t.length <= MAX_LEN ? t : `${t.slice(0, MAX_LEN - 1)}…`
}

const strip = (s) => String(s || '').replace(/```json/g, '').replace(/```/g, '').trim()

/** 判断本机模型是否可用（连不上就整段跳过，不拖慢交接）。 */
export async function modelReady(timeoutMs = 1500) {
  try {
    const ac = new AbortController()
    const t = setTimeout(() => ac.abort(), timeoutMs)
    const r = await fetch(`${BASE}/api/tags`, { signal: ac.signal })
    clearTimeout(t)
    if (!r.ok) return false
    const j = await r.json()
    return (j.models || []).some((m) => String(m.name || '').startsWith(DEFAULT_MODEL.split(':')[0]))
  } catch {
    return false
  }
}

/**
 * 用本地模型从一段文本里抽因果边。
 * @returns {Promise<Array<{cause:string,effect:string,evidence:string,source:'model'}>>}
 */
export async function modelExtract(text, { model = DEFAULT_MODEL, timeoutMs = 8000, max = 3 } = {}) {
  const src = String(text || '').trim()
  if (src.length < 8) return []
  // 2026-12-11 实测教训：模型会把「并列」当「因果」（「他喜欢蓝色，我买了件红衣服」→
  // 抽成「喜欢蓝色→买红衣服」），而词又都在原文里，程序核证据拦不住。
  // 所以先看原文有没有因果信号词；一个都没有，这段就不交给模型抽。
  // 宁可漏一条真边，也不写一条假边（跟 causal-tags 的原始原则一致）。
  if (!/因为|所以|由于|因此|结果|害得|导致|造成|只好|只能|于是|这才|才会/.test(src)) return []
  try {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    const r = await fetch(`${BASE}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: ac.signal,
      body: JSON.stringify({
        model,
        stream: false,
        options: { temperature: 0 },
        messages: [
          {
            role: 'user',
            // 2026-12-11 实测：一旦要求「evidence 必须原文照抄」，1.5b 干脆输出 []（罢工）。
            // 所以先让它自由抽，证据交给程序自己核——cause/effect 得有 3 字落在原文里。
            content:
              '从下面这段里抽因果边。只输出 JSON 数组，每项 {"cause":"…","effect":"…"}。' +
              '抽不到就输出 []，不要解释。\n' + src,
          },
        ],
      }),
    })
    clearTimeout(timer)
    if (!r.ok) return []
    const j = await r.json()
    let arr = []
    try {
      arr = JSON.parse(strip(j?.message?.content))
    } catch {
      return []
    }
    if (!Array.isArray(arr)) return []
    const norm = (s) => String(s || '').replace(/[\s，。；、！？""''（）()\[\]【】…—\-·,.;:!?'"]/g, '')
    const t = norm(src)
    // 证据校验（程序自己核，不靠模型给）：
    // cause 和 effect 里各得有 3 字片段在原文出现过，防它凭空编。
    const grounded = (s) => {
      const v = norm(s)
      if (v.length < 2) return false
      if (v.length <= 3) return t.includes(v)
      for (let i = 0; i + 3 <= v.length; i++) if (t.includes(v.slice(i, i + 3))) return true
      return false
    }
    return arr
      .filter((x) => x && x.cause && x.effect)
      .filter((x) => grounded(x.cause) && grounded(x.effect))
      .slice(0, max)
      .map((x) => ({ cause: clip(x.cause), effect: clip(x.effect), evidence: clip(x.evidence || ''), source: 'model' }))
  } catch {
    return []
  }
}
