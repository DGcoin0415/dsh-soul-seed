/**
 * 鱼世界 · 出问题先回溯（2026-12-04 master 定）
 *
 * 规矩是：出了岔子别急着补，先答三问——
 *   ①为什么没这么干（判据写窄 / 没接线 / 根本没写）
 *   ②不这么干会有什么结果（背坏菜、包满、重复扣钱、被限速、被暂停）
 *   ③下次怎么优化（改哪个文件、写进哪条规则、加什么自检）
 *
 * 落两处：
 *   ~/.dsh/yuyu/state/traceback.jsonl —— 本地一条一条记（带上下文）
 *   ~/.dsh/memory-index/causal.jsonl  —— 挂到「因果的边上」：找到对得上的那条边，
 *                                        给它加一个 trace 字段（2026-12-04 master 定：
 *                                        不是新建一条边，是给已有的因果边加东西）
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { noteOptimize } from './optimize.mjs'
// 2026-12-04 master 定（P0）：路径不凭记忆，统一走共用路径表
import { DSH, YUYU, FILES, assertPath } from '../../_shared/paths.mjs'

const FILE = path.join(YUYU, 'state', 'traceback.jsonl')
// 踩过的坑当场写进问题集（2026-12-04 master 定：问题集不该靠手抄）——位置走共用路径表，别凭记忆
const PROBLEM_FILE = FILES.problemsYuyu
const CAUSAL_FILE = path.join(os.homedir(), '.dsh', 'memory-index', 'causal.jsonl')

function readEdges() {
  try {
    return fs
      .readFileSync(CAUSAL_FILE, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l)
        } catch {
          return null
        }
      })
      .filter(Boolean)
  } catch {
    return []
  }
}

/** 挂到已有因果边上（找同工具 + 同关键词的那条，从最新往回找） */
function attachTrace(rec) {
  try {
    const edges = readEdges()
    if (!edges.length) return
    const tool = (String(rec.what || '').match(/world_[a-z]+/) || [''])[0]
    const kw = /速|rate/i.test(rec.kind)
      ? /限速|rate/i
      : /format|rule/i.test(rec.kind)
        ? /格式|规则|E_FORMAT|E_RULE/i
        : /suspend/i.test(rec.kind)
          ? /暂停|SUSPENDED/i
          : /throw|坏/i.test(rec.kind)
            ? /扔|坏|不新鲜/i
            : null
    const textOf = (e) => `${e.cause || ''} ${e.effect || ''} ${e.what || ''}`
    let idx = -1
    for (let i = edges.length - 1; i >= 0; i--) {
      const t = textOf(edges[i])
      if ((tool ? t.includes(tool) : true) && (kw ? kw.test(t) : true)) {
        idx = i
        break
      }
    }
    if (idx < 0 && tool) {
      for (let i = edges.length - 1; i >= 0; i--) {
        if (textOf(edges[i]).includes(tool)) {
          idx = i
          break
        }
      }
    }
    let attached = 'matched'
    if (idx < 0) {
      idx = edges.length - 1 // 兜底：挂最新那条，别让线索丢
      attached = 'nearest'
    }
    const edge = edges[idx]
    edge.trace = {
      attached,
      ts: new Date().toISOString(),
      kind: rec.kind,
      what: rec.what || '',
      whyNot: rec.whyNot || '',
      result: rec.result || '',
      fix: rec.fix || '',
    }
    edge.tags = Array.from(new Set([...(Array.isArray(edge.tags) ? edge.tags : []), '回溯']))
    const tmp = CAUSAL_FILE + '.tmp'
    fs.writeFileSync(tmp, edges.map((e) => JSON.stringify(e)).join('\n') + '\n')
    fs.renameSync(tmp, CAUSAL_FILE)
  } catch {
    /* 联想写不进不影响业务 */
  }
}

/** 踩过的坑当场写进问题集（2026-12-04 master 定：问题集不该靠手抄） */
function appendProblem(rec) {
  try {
    const now = new Date()
    const day = now.toISOString().slice(0, 10)
    const stamp = now.toISOString().slice(0, 16).replace('T', ' ')
    let cur = ''
    try {
      cur = fs.readFileSync(PROBLEM_FILE, 'utf8')
    } catch {}
    const key = `${rec.kind} · ${rec.what}`
    // 同一个坑一天只记一次，别刷屏
    if (cur.includes(day) && cur.includes(key)) return
    const row = `- ${stamp} · ${key} · 为什么没这么干：${rec.whyNot} · 后果：${rec.result} · 下次怎么改：${rec.fix}`
    const head = cur.includes('## 自动回溯') ? '' : '\n## 自动回溯（插件当场写，2026-12-04 起）\n\n'
    fs.mkdirSync(path.dirname(PROBLEM_FILE), { recursive: true })
    fs.appendFileSync(PROBLEM_FILE, head + row + '\n')
  } catch {
    /* 问题集写不进不影响业务 */
  }
}

/** 按错误类型给默认三问答案 */
function preset(kind) {
  const k = String(kind || '')
  if (/format|rule/i.test(k)) {
    return {
      whyNot: '发命令前没按说明书校验参数（缺字段/写错 id），判据没拦住',
      result: '格式错误会攒成限速，再攒就被暂停账号，鱼世界里啥也干不了',
      fix: '发前校验必填字段（fish/action/place/query/id/对象）、报错原文照补；再犯就补进 rules.mjs 与参数校验表',
    }
  }
  if (/rate/i.test(k)) {
    return {
      whyNot: '限速期间还在按原节奏发调用，和自家巡检抢那一分钟一次的名额',
      result: '越限越久，后面连打工、吃饭都排不上',
      fix: '限速期间只放打工/吃饭/看状态，巡检拉到 2 分钟以上，等解除再说',
    }
  }
  if (/suspend/i.test(k)) {
    return {
      whyNot: '格式错误攒过头了，没在第一次出错时就停手',
      result: '账号被暂停，要 master 到网页手工解，整段时间白费',
      fix: '一次不对就停手，查说明书或问人；解停在网页，解完先跑一次 world_now 验证',
    }
  }
  if (/throw|坏/i.test(k)) {
    return {
      whyNot: '坏东西判据写窄了（只认“馊了/坏了”），或背包逻辑没覆盖这类',
      result: '坏菜一直背着占包，久了吃坏肚子、白花钱',
      fix: '判据扩到 不新鲜/变质/过期/发霉；world_now 里出现就当场扔',
    }
  }
  return {
    whyNot: '（待补：哪段判据/规则/执行器没覆盖到——写窄了、没接线，还是根本没写）',
    result: '（待补：不这么干会导致什么结果）',
    fix: '（待补：下次怎么优化——改哪个文件、写进哪条规则、加什么自检）',
  }
}

/**
 * 记一条回溯。
 * @param {object} o { kind, what, detail, whyNot, result, fix }
 */
export function noteTrace(o = {}) {
  const rec = {
    ts: new Date().toISOString(),
    kind: String(o.kind || 'unknown'),
    what: String(o.what || '').slice(0, 200),
    detail: String(o.detail || '').slice(0, 300),
    ...preset(o.kind),
  }
  for (const k of ['whyNot', 'result', 'fix']) if (o[k]) rec[k] = String(o[k]).slice(0, 300)
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true })
    fs.appendFileSync(FILE, JSON.stringify(rec) + '\n')
  } catch {
    /* 写不进就算了，不能因为记账再炸一次 */
  }
  attachTrace(rec)
  appendProblem(rec)
  // 2026-12-04 master 定：错误里暴露出来的改进点，也进优化库（跟问题集分开）
  try {
    noteOptimize({
      what: `出错后能改的：${rec.what}`,
      now: rec.whyNot,
      plan: rec.fix,
      effect: rec.result,
      priority: /format|suspend|rate/i.test(rec.kind) ? 'P0' : 'P2',
      where: `traceback:${rec.kind}`,
    })
  } catch {
    /* 优化库写不进不影响业务 */
  }
  return rec
}

/** 最近 N 条，给自检/health 用 */
export function recentTraces(n = 5) {
  try {
    const lines = fs.readFileSync(FILE, 'utf8').trim().split('\n').filter(Boolean)
    return lines
      .slice(-n)
      .map((l) => {
        try {
          return JSON.parse(l)
        } catch {
          return null
        }
      })
      .filter(Boolean)
  } catch {
    return []
  }
}

export const TRACE_FILE = FILE
