// gates.mjs — dsh-evolve 通用「闸 + 因果」主体（2026-12-17 master 定：自进化独立运作，看闸和因果告诉你优化哪，不止鱼世界）
// 读两份本机证据（只读）：
//   ① 闸：~/.dsh/claim-check/intercepts.json（启用的规则）+ claim-check.log（拦截/提醒命中次数，按规则 id 数）
//   ② 因果：~/.dsh/memory-index/causal.jsonl（最近 3 天同类因出现次数）
// 输出：该优化哪条闸（命中太多→加 softFirst/调阈值/拆规则）、哪类因果反复出现→该做成闸。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HOME = os.homedir()
const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return d } }
const readLines = (p) => { try { return fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean) } catch { return [] } }

export function makeGatesSubject({ dsh = path.join(HOME, '.dsh'), im = '' } = {}) {
  const imDir = im || path.join(dsh, 'im')
  const ccDir = path.join(dsh, 'claim-check')
  return {
    name: '闸与因果（通用）',
    paramBounds: {},
    historyKey: 'gatesEvolveHistory',
    markerKey: 'gatesLastEvolveDay',
    stateDir: path.join(dsh, 'evolve', 'reports'),
    suggestFile: path.join(imDir, 'shared', '资料', '进化建议-闸与因果.md'),
    collect: ({ day }) => ({ day, now: Date.now(), logLines: [], ledger: [], state: {}, plan: {}, incidents: [], nowText: '', visited: '', did: '' }),
    diagnoseExtra: () => {
      const out = []
      const push = (severity, title, evidence, advice) => out.push({ severity, title, evidence, advice, auto: false })
      // ① 闸：规则启用情况 + 日志命中数
      const rules = readJson(path.join(ccDir, 'intercepts.json'), [])
      const list = Array.isArray(rules) ? rules : (rules.rules || [])
      const hits = {}
      const logFile = path.join(ccDir, 'claim-check.log')
      for (const line of readLines(logFile)) {
        const m = String(line).match(/(?:拦截|提醒|拦住|warn)[^\n]*?(I\d+|[A-Za-z\u4e00-\u9fa5]{2,10}(?:闸|库))/)
        if (m) hits[m[1]] = (hits[m[1]] || 0) + 1
      }
      // 也算 evaluateAction 返回的 ruleId 记录（如有单独计数文件）
      const cnt = readJson(path.join(ccDir, 'counts.json'), {})
      for (const [k, v] of Object.entries(cnt || {})) if (typeof v === 'number') hits[k] = Math.max(hits[k] || 0, v)
      const hot = Object.entries(hits).filter(([, n]) => n >= 5).sort((a, b) => b[1] - a[1]).slice(0, 5)
      if (hot.length) {
        push('P1', '闸命中偏多', hot.map(([k, n]) => `${k}×${n}`).join('、'), '看是误拦（放宽/加 softFirst）还是该拆规则；已按规则 id 列在这，逐条核日志原文')
      }
      const enabled = list.filter((r) => r && r.enabled !== false).map((r) => r.id).filter(Boolean)
      if (enabled.length) push('P2', `生效闸 ${enabled.length} 条`, enabled.join('、'), '确认都有 softFirst/冷却/上限，别全是硬拦')
      // ② 因果：最近 3 天重复出现的「因」
      const causal = readLines(path.join(dsh, 'memory-index', 'causal.jsonl'))
      const now = Date.now()
      const byCause = {}
      for (const l of causal) {
        let e; try { e = JSON.parse(l) } catch { continue }
        const t = Date.parse(e.ts || e.at || e.validAt || '')
        if (!Number.isFinite(t) || now - t > 3 * 86400e3) continue
        const c = String(e.cause || e.effect || '').slice(0, 40)
        if (c) byCause[c] = (byCause[c] || 0) + 1
      }
      const hotC = Object.entries(byCause).filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]).slice(0, 5)
      for (const [c, n] of hotC) push('P1', `同类因果反复出现 ×${n}`, c, '这类事反复发生 → 考虑做成闸（硬/软/时限）或改默认做法，而不是每次靠自觉')
      if (!out.length) push('P2', '闸与因果没发现异常', '命中<5、重复因<3', '不用动')
      return out
    },
  }
}
