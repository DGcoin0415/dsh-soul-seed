// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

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
      // 2026-12-11 改（master 定：失败反推要接边库）：以前找不到匹配边就兜底挂「最新那条」，
      // 等于把这次失败的原因赖到一条无关的边上，越挂越脏。现在找不到就新建一条：
      // 「出了什么」→「为什么 / 怎么修」，标 candidate，等人确认。
      const edge = {
        id: `e-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        ts: new Date().toISOString(),
        cause: String(rec.what || rec.kind || '出错').slice(0, 120),
        effect: String(rec.whyNot || rec.fix || rec.result || '原因未明').slice(0, 120),
        tags: ['回溯', '失败反推', 'candidate'],
        source: 'yuyu-world:traceback',
        trace: {
          attached: 'new',
          ts: new Date().toISOString(),
          kind: rec.kind,
          what: rec.what || '',
          whyNot: rec.whyNot || '',
          result: rec.result || '',
          fix: rec.fix || '',
        },
      }
      edges.push(edge)
      const tmpNew = CAUSAL_FILE + '.tmp'
      fs.writeFileSync(tmpNew, edges.map((e) => JSON.stringify(e)).join('\n') + '\n')
      fs.renameSync(tmpNew, CAUSAL_FILE)
      return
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
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/traceback.mjs", e) }
    const key = `${rec.kind} · ${rec.what}`
    // 同一个坑一天只记一次，别刷屏
    if (cur.includes(day) && cur.includes(key)) return
    // 2026-12-10 修：不再只记套话——带上位置和报错原文，否则回头根本定位不了
    const where = rec.where ? ` · 位置：${rec.where}` : ''
    const raw = rec.detail ? ` · 报错原文：${String(rec.detail).replace(/\s+/g, ' ').slice(0, 200)}` : ''
    const row = `- ${stamp} · ${key}${where}${raw} · 为什么没这么干：${rec.whyNot} · 后果：${rec.result} · 下次怎么改：${rec.fix}`
    const head = cur.includes('## 自动回溯') ? '' : '\n## 自动回溯（插件当场写，2026-12-04 起）\n\n'
    fs.mkdirSync(path.dirname(PROBLEM_FILE), { recursive: true })
    fs.appendFileSync(PROBLEM_FILE, head + row + '\n')

    // 2026-12-10 加（体检报告第 2 条）：同一个坑第 2 次出现就别再只记一条——
    // 计数落 state/traceback-streak.json，第 2 次起在问题集里插一条「升级」，
    // 提示把它做成闸门而不是继续记日记；7 天内只升级一次，免刷屏。
    try {
      const sigFile = path.join(YUYU, 'state', 'traceback-streak.json')
      let st = {}
      try { st = JSON.parse(fs.readFileSync(sigFile, 'utf8')) || {} } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/traceback.mjs", e) }
      const nowMs = Date.now()
      const e = st[key] && typeof st[key] === 'object' ? st[key] : { count: 0, escalatedAt: 0 }
      e.count = Number(e.count || 0) + 1
      e.last = stamp
      if (e.count >= 2 && nowMs - Number(e.escalatedAt || 0) > 7 * 24 * 3600 * 1000) {
        e.escalatedAt = nowMs
        fs.appendFileSync(
          PROBLEM_FILE,
          `- ⚠ ${stamp} · 【升级】同一类坑第 ${e.count} 次出现：${key}${where}${raw} · 别再记日记，改成代码里的闸门或发前校验\n`,
        )
      }
      st[key] = e
      fs.mkdirSync(path.dirname(sigFile), { recursive: true })
      fs.writeFileSync(sigFile, JSON.stringify(st, null, 2))
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/traceback.mjs", e) }
  } catch {
    /* 问题集写不进不影响业务 */
  }
}

/** 2026-12-10 加（体检报告第 2 条收尾）：报错原文里常带调用栈，把「文件:行号」抽出来，
 *  问题集里那条记录就能直接定位到哪一行，不再只写「去某处看判据」。抽不到就返回空串。 */
function whereFromDetail(detail) {
  const s = String(detail || '')
  const m = s.match(/((?:[A-Za-z]:)?[\\/][^\s():]+\.(?:mjs|js|cjs|ts)):(\d+)/)
  return m ? `${m[1]}:${m[2]}` : ''
}

/** 按错误类型给默认三问答案 */
function preset(kind) {  const k = String(kind || '')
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
    where: String(o.where || o.file || whereFromDetail(o.detail) || '').slice(0, 200),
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
