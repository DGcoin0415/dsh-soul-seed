// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * dsh-evolve · 系统主体（2026-12-10 master 定：把别的插件也连上，自进化不只盯鱼世界）
 *
 * 跟鱼世界那种「从日志里数信号」不同，这里每个插件只有人能核对的硬事实：
 *   ① 签到      今天有没有 provider 需要重新登录 / 失败
 *   ② 体检      今天 selfcheck 有没有不通过
 *   ③ 子代理    今天有没有卡住 / 被杀 / 超时的
 *   ④ 压缩      slim-context 的成本闸今天拦了几次（拦多了说明上下文太大）
 *   ⑤ 记忆链路  夜间管道产物几天没更新
 *   ⑥ 迭代      候选改动积压多少条没看
 *   ⑦ 花钱      每轮平均花费、工具调用次数（省钱的账）
 *   ⑧ 自进化    待批清单积压多久、参数是不是在来回调、报告是不是连续「没问题」
 *
 * 全程只读别的插件的文件；要改的一律进待批清单，不自己动别人。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const readJson = (p, d) => {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return d }
}
const readLines = (p) => {
  try { return fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean) } catch { return [] }
}
const mtime = (p) => {
  try { return fs.statSync(p).mtimeMs } catch { return 0 }
}
const bjDay = (ts) => {
  const t = Date.parse(ts)
  if (!Number.isFinite(t)) return ''
  return new Date(t + 8 * 3600e3).toISOString().slice(0, 10)
}
const daysBetween = (a, b) => Math.max(0, Math.floor((b - a) / 86400e3))

export function makeSystemSubject({ dsh = path.join(os.homedir(), '.dsh'), im = '' } = {}) {
  const imDir = im || path.join(dsh, 'im')
  return {
    name: '系统',
    paramBounds: {}, // 别的插件一律不自动调参，只出建议
    historyKey: 'systemEvolveHistory',
    markerKey: 'systemLastEvolveDay',
    stateDir: path.join(dsh, 'evolve', 'reports'),
    suggestFile: path.join(imDir, 'shared', '资料', '进化建议-系统.md'),
    collect: ({ day, now = Date.now() }) => ({
      day,
      now,
      logLines: [],
      ledger: [],
      state: {},
      plan: {},
      incidents: [],
      nowText: '',
      visited: '',
      did: '',
    }),
    diagnoseExtra: (ev) => {
      const day = ev.day
      const now = ev.now || Date.now()
      const out = []
      const push = (severity, title, evidence, advice) => out.push({ severity, title, evidence, advice, auto: false })

      // ① 签到：今天有需要重新登录 / 失败的
      try {
        const st = readJson(path.join(dsh, 'dsh-checkin-all', 'state.json'), {})
        const bad = []
        for (const [k, v] of Object.entries(st.providers || {})) {
          const a = v?.lastAttempt || {}
          if (a.day === day && (a.outcome === 'needs_login' || a.outcome === 'failed')) bad.push(`${k}（${a.outcome}）`)
        }
        if (bad.length) {
          push('P1', '签到有失败', `今天 ${bad.length} 个服务没签成：${bad.join('、')}`,
            '这几个要去面板点「登录」重新授权；授权过期不会自己好，每天的积分就白丢了。')
        }
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/system.mjs", e) }

      // ② 体检：今天 selfcheck 有没有不通过
      try {
        const rows = readLines(path.join(dsh, 'selfcheck', 'history.jsonl'))
          .map((l) => { try { return JSON.parse(l) } catch { return null } })
          .filter((r) => r && bjDay(r.at) === day)
        const bad = rows.filter((r) => r.ok === false)
        if (bad.length) {
          const last = bad[bad.length - 1]
          push('P1', '插件体检没通过', `今天体检 ${rows.length} 次，${bad.length} 次不通过；最近失败：${(last.failed || []).join('、') || '未知'}`,
            '先看 selfcheck 的 last-report.md 哪一项红；体检项红了别忽略，后面插件出错都从这儿开始。')
        }
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/system.mjs", e) }

      // ③ 子代理：今天卡住 / 被杀 / 超时的
      try {
        const runs = readLines(path.join(dsh, 'agent-watch', 'runs.jsonl'))
          .map((l) => { try { return JSON.parse(l) } catch { return null } })
          .filter((r) => r && bjDay(r.end || r.lastCheck || r.start) === day)
        const bad = runs.filter((r) => ['stuck', 'killed', 'timeout', 'aborted'].includes(String(r.status)))
        if (bad.length) {
          push('P1', '子代理异常收场', `今天 ${bad.length} 个子代理 ${[...new Set(bad.map((r) => r.status))].join('/')}：${bad.slice(0, 3).map((r) => r.name || r.id).join('、')}`,
            '先看它卡在哪一步；同一个子代理连续两次异常就别原样重跑，换路或拆小。')
        }
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/system.mjs", e) }

      // ④ 压缩：今天真压了几次（反复顶到硬顶才是问题；cost-gate 拦下是保护缓存，不算）
      try {
        const rows = readLines(path.join(dsh, 'slim-context', 'audit.jsonl'))
          .map((l) => { try { return JSON.parse(l) } catch { return null } })
          .filter((r) => r && bjDay(r.ts) === day)
        const pruned = rows.filter((r) => String(r.action) === 'prune')
        if (pruned.length >= 5) {
          const last = pruned[pruned.length - 1]
          push('P2', '上下文老顶到硬顶',
            `今天压了 ${pruned.length} 次；最近一次压前 ${last.before ?? '?'} tok → 压后 ${last.after ?? '?'} tok`,
            '反复顶到线说明单轮本来就太重：先砍工具定义（按需开）和常驻页字数，比事后压更省。')
        }
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/system.mjs", e) }

      // ⑤ 记忆链路：夜间管道产物是不是几天没更新
      try {
        const causal = mtime(path.join(dsh, 'memory-index', 'causal-extracted.json'))
        if (causal) {
          const stale = daysBetween(causal, now)
          if (stale >= 3) {
            push('P1', '夜间管道像停了', `记忆的因果产物 ${stale} 天没更新（最后 ${new Date(causal + 8 * 3600e3).toISOString().slice(0, 10)}）`,
              '查 memory-index 的 night-job 是不是没跑起来（03:00 那条），或者跑一半报错；夜间活全在这条链上。')
          }
        }
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/system.mjs", e) }

      // ⑥ 迭代：候选改动积压
      try {
        const st = readJson(path.join(dsh, 'iterate', 'state.json'), {})
        const packs = Array.isArray(st.packs) ? st.packs : []
        const waiting = packs.filter((p) => String(p.status) === '待看')
        if (waiting.length >= 5) {
          push('P2', '候选改动积压', `${waiting.length} 份候选改动还没看（done ${(st.done || []).length} / skip ${(st.skipped || []).length}）`,
            '积压多了就不值钱了：挑两份最近真正要改的做掉，其余标 skip，别让清单变垃圾场。')
        }
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/system.mjs", e) }

      // ⑦ 花钱：每轮平均花费（slim-context 的 ctx-alert 写的快照）
      try {
        const st = readJson(path.join(imDir, '.cost-alert-state.json'), null)
        if (st && st.at) {
          const age = daysBetween(Date.parse(st.at), now)
          const avg = Number(st.avgCny)
          const th = Number(st.threshold) > 0 ? Number(st.threshold) : 1
          if (age >= 2) {
            push('P2', '花费监控停了', `花费快照 ${age} 天没更新（最后 ${bjDay(st.at)}）`,
              '没人看钱就没人省钱：查 slim-context 的 ctx-alert 是不是没挂上。')
          } else if (Number.isFinite(avg) && avg >= th) {
            push(avg >= th * 3 ? 'P0' : 'P1', '每轮花费偏高',
              `最近一轮平均 ¥${avg.toFixed(2)}、${st.avgCalls ?? '?'} 次工具调用（阈值 ¥${th}）`,
              '先砍上下文和工具：工具按需开（tool-gate），历史该压就压；别让每轮都带着全量工具定义跑。')
          }
        }
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/system.mjs", e) }

      // ⑧ 自进化自己：待批积压、参数来回调、报告连续没问题
      try {
        const files = []
        try {
          for (const f of fs.readdirSync(path.join(imDir, 'shared', '资料'))) {
            if (/^进化建议.*\.md$/.test(f)) files.push(path.join(imDir, 'shared', '资料', f))
          }
        } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/system.mjs", e) }
        const pend = []
        for (const f of files) {
          for (const l of readLines(f)) {
            const m = l.match(/^- \[ \] (\d{4}-\d{2}-\d{2})/)
            if (m) pend.push(m[1])
          }
        }
        if (pend.length) {
          const oldest = pend.sort()[0]
          const age = daysBetween(Date.parse(oldest + 'T00:00:00+08:00'), now)
          if (age >= 5) {
            push('P1', '待批积压', `待批清单 ${pend.length} 条，最老一条提了 ${age} 天还没批`,
              '要么批、要么标「不做」划掉；一直挂着等于没提。')
          }
        }
        // 参数来回调：同一个 key 最近 10 次里出现 3 次以上
        const hist = []
        const addHist = (p) => {
          const st = readJson(p, {})
          if (Array.isArray(st.evolveHistory)) hist.push(...st.evolveHistory)
        }
        addHist(path.join(dsh, 'yuyu', 'wake.json'))
        for (const f of (() => { try { return fs.readdirSync(path.join(dsh, 'evolve')).filter((x) => x.endsWith('.json')) } catch { return [] } })()) {
          addHist(path.join(dsh, 'evolve', f))
        }
        const recent = hist.slice(-10)
        const byKey = {}
        for (const r of recent) byKey[r.key] = (byKey[r.key] || 0) + 1
        const churn = Object.entries(byKey).filter(([, n]) => n >= 3)
        if (churn.length) {
          push('P2', '参数来回调', `${churn.map(([k, n]) => `${k} 调了 ${n} 次`).join('、')}`,
            '同一个参数反复调，说明边界或者判断条件不对；别再调了，去看那段逻辑。')
        }
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/system.mjs", e) }

      // ⑨ 工具组：长期没用的（关掉就是省钱——工具定义每轮都进上下文）
      try {
        const st = readJson(path.join(imDir, 'tool-gate-stats.json'), {})
        const groups = st.groups || {}
        const stale = Object.entries(groups).filter(([, g]) => {
          const calls = Number(g.calls) || 0
          const last = Number(g.lastUsedMs) || 0
          return calls < 10 && last && now - last > 7 * 86400e3
        })
        const idleShut = Object.values(groups).reduce((a, g) => a + (Number(g.shutByIdle) || 0), 0)
        if (stale.length >= 2) {
          push('P2', '工具组长期没用',
            `${stale.length} 组一周没动过：${stale.map(([n, g]) => `${n}（${g.calls} 次，最后 ${g.lastUsed}）`).join('、')}`,
            '默认关掉这些组：工具定义每轮都进上下文，关一组就省一份 token。')
        } else if (idleShut >= 30) {
          push('P2', '工具组开太多常被闲置关', `累计被闲置关 ${idleShut} 次`,
            '开的时候按需开，别一上来全开；闲置自动关说明默认开得偏多。')
        }
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/system.mjs", e) }

      // ⑩ 推送：今天失败几次
      try {
        const rows = readLines(path.join(imDir, 'state', 'notify.log')).filter((l) => l.includes(day))
        const bad = rows.filter((l) => /失败|发送失败/.test(l))
        if (bad.length >= 3) {
          push('P1', '推送失败多', `今天 ${bad.length} 次；最近：${bad[bad.length - 1].slice(0, 70)}`,
            '看是不是会话不在了或通道断了；失败要能补发，别让消息悄悄丢了。')
        }
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/system.mjs", e) }

      // ⑪ 模型轮换：日志几天没动 / 今天报错
      try {
        const rows = readLines(path.join(imDir, 'model-rotator.log'))
        if (rows.length) {
          const lastTs = Date.parse(String(rows[rows.length - 1]).slice(0, 24))
          if (Number.isFinite(lastTs) && now - lastTs > 3 * 86400e3) {
            push('P2', '模型轮换没在用', `最后一条 ${String(rows[rows.length - 1]).slice(0, 19)}（${daysBetween(lastTs, now)} 天前）`,
              '轮换不跑就吃不到便宜时段/备用池；查 model-rotator 是不是没挂上。')
          }
          const errs = rows.filter((l) => l.includes(day) && /无可用|失败|不可用/.test(l))
          if (errs.length) {
            push('P1', '模型轮换报错', `今天 ${errs.length} 条：${errs[errs.length - 1].slice(0, 70)}`,
              '备用池没接上会直接卡住；把可用模型补齐再开轮换。')
          }
        }
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/system.mjs", e) }

      // ⑫ 轨道：今天有没有跑、有没有失败
      try {
        const rows = readLines(path.join(imDir, 'shared', '轨道运行.md')).filter((l) => l.includes(day))
        if (!rows.length) {
          push('P1', '轨道今天没跑', 'shared/轨道运行.md 今天 0 条记录',
            '定时巡检/硬点全走这条轨道；没记录说明插件没挂上，或调度没触发。')
        } else {
          const bad = rows.filter((l) => /失败/.test(l))
          if (bad.length) {
            push('P2', '轨道有失败', `今天 ${rows.length} 条里 ${bad.length} 条失败；最近：${bad[bad.length - 1].slice(0, 70)}`,
              '失败的先看是没到点还是接了不住；同一条连续失败就停手查原因。')
          }
        }
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/system.mjs", e) }

      // ⑬ 常驻页体积（每轮都带的，最直接影响钱包）
      try {
        const chars = (p) => {
          try { return fs.readFileSync(p, 'utf8').replace(/\s/g, '').length } catch { return 0 }
        }
        const total = chars(path.join(imDir, 'SHARED-STATE.md')) + chars(path.join(imDir, 'AGENTS.md'))
        if (total > 12000) {
          push('P2', '常驻页偏大', `根页+AGENTS 共 ${total} 字（约 ${Math.round(total / 1.8)} token，每轮都带）`,
            '常驻内容每轮都进上下文：能下沉成「按需读」的就下沉，只留判断依据。')
        }
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/system.mjs", e) }

      // ⑭ 同类错反复出现却没做成闸门（2026-12-10 master 定）
      // 逻辑：能判定的错写成代码拦/自愈，判不了的才留提示词。反复靠提醒=没堵住。
      // 判据：待批/历史条目里同一个「标题」跨 2 天以上重复出现，且正文没提闸门。
      try {
        const items = []
        try {
          for (const f of fs.readdirSync(path.join(imDir, 'shared', '资料'))) {
            if (!/^进化建议.*\.md$/.test(f)) continue
            for (const l of readLines(path.join(imDir, 'shared', '资料', f))) {
              const m = l.match(/^- \[[ x]\] (\d{4}-\d{2}-\d{2}) \[P\d\] (.+)$/)
              if (!m) continue
              const body = m[2]
              const title = body.split('（依据')[0].split('：')[0].trim()
              const key = title.replace(/[0-9０-９]/g, '').replace(/[，。、；：!?！？\s]/g, '').slice(0, 20)
              if (!key) continue
              items.push({ key, title, date: m[1], body })
            }
          }
        } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/system.mjs", e) }
        const byKey = {}
        for (const it of items) (byKey[it.key] ||= []).push(it)
        for (const [, list] of Object.entries(byKey)) {
          if (list.length < 2) continue
          const days = [...new Set(list.map((x) => x.date))]
          const gated = list.some((x) => /闸|硬拦|已接|代码里|自动拦|自愈|改成脚本/.test(x.body))
          if (gated) continue
          push('P1', '同类错反复出现，还没做成闸门',
            `「${list[0].title}」重复出现 ${list.length} 次（${days.join('、')}），还只是提醒`,
            '别再写一遍提醒：能判定的写成脚本拦下来或失败自愈，判不了的才留提示词。')
        }
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/system.mjs", e) }

      return out
    },
  }
}

export default { makeSystemSubject }
