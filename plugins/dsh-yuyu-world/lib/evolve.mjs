// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * 鱼世界 · 自进化主体（2026-12-09 master 定：引擎通用，主体在这里）
 *
 * 引擎在 `plugins/dsh-evolve/lib/engine.mjs`；这里只提供鱼世界特有的部分：
 *   怎么收证据、哪些参数能自动调、固定点有哪些、待批清单写哪。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runEvolution, rollbackLast as engineRollback } from '../../dsh-evolve/lib/engine.mjs'
import { runBoundedEvolution } from '../../dsh-evolve/lib/auto-apply.mjs'
import { fileURLToPath } from 'node:url'
import { countSignals, diagnose, proposeParams, applyParams } from '../../dsh-evolve/lib/engine.mjs'
import { PARAM_BOUNDS as BOUNDS } from './param-bounds.mjs'

export { countSignals, diagnose, proposeParams, applyParams }

const STATE = (yuyuDir) => path.join(yuyuDir, 'state')
const file = (yuyuDir, ...p) => path.join(STATE(yuyuDir), ...p)

/** 鱼世界能自动调的参数（上下界唯一来源在 param-bounds.mjs）。 */
export const PARAM_BOUNDS = BOUNDS

/** 固定点：一天该有的（漏了要报）。 */
export const ROUTINES = [
  { name: '吃', test: /吃|餐|面|饭|包子|烤串/ },
  { name: '菜园', test: /浇水|菜地|菜园/ },
  { name: '洗漱', test: /洗脸|刷牙|洗澡/ },
]

function readJsonSafe(p, dflt) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return dflt }
}
function readLinesSafe(p) {
  try { return fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean) } catch { return [] }
}

/** 收证据：全本地。 */
export function collect({ yuyuDir, day, now = Date.now() }) {
  const logLines = readLinesSafe(path.join(yuyuDir, 'log', '.boot.log')).filter((l) => l.includes(day))
  const ledger = readLinesSafe(file(yuyuDir, 'ledger.jsonl'))
    .map((l) => { try { return JSON.parse(l) } catch { return null } })
    .filter((r) => r && String(r.at || '').slice(0, 10) === day)
  const state = readJsonSafe(path.join(yuyuDir, 'wake.json'), {})
  const plan = readJsonSafe(path.join(yuyuDir, 'plan.json'), {})
  const incidents = readLinesSafe(file(yuyuDir, 'incidents.jsonl'))
    .map((l) => { try { return JSON.parse(l) } catch { return null } })
    .filter((r) => r && String(r.ts || '').slice(0, 10) === day)
  const nowText = String(state.lastNowText || '')
  const visited = (nowText.match(/到过\s*([^\n]*)/) || [])[1] || ''
  const did = (nowText.match(/做过\s*([^\n]*)/) || [])[1] || ''
  return { day, now, logLines, ledger, state, plan, incidents, nowText, visited, did }
}

/** 主体适配器。 */
export function makeSubject(yuyuDir) {
  return {
    name: '鱼世界',
    paramBounds: PARAM_BOUNDS,
    historyKey: 'evolveHistory',
    markerKey: 'lastEvolveDay',
    routines: ROUTINES,
    expectLedger: /送外卖|打零工|卖/,
    stateDir: STATE(yuyuDir),
    suggestFile: path.join(yuyuDir, '..', 'im', 'shared', '资料', '进化建议.md'),
    collect: ({ day, now }) => collect({ yuyuDir, day, now }),
    /**
     * 鱼世界自己的判断（2026-12-09 加）。
     * 起因：引擎只看通用信号，今天「饿着站在海堤上」「唤醒一直找不到会话」都没报出来。
     * 每条都要有日志依据，不许凭感觉。
     */
    diagnoseExtra: (ev) => {
      const out = []
      const lines = ev.logLines || []
      const did = String(ev.did || '')
      const count = (re) => lines.filter((l) => re.test(l)).length

      // ① 饿着没吃：日志里反复提醒饿，但「做过」里没有吃
      const hungry = count(/饿了|有点饿|饿了先找地方吃/)
      const ate = /吃|餐|面|饭|包子|烤串|喝杯/.test(did)
      if (hungry >= 3 && !ate) {
        out.push({
          kind: 'hungry-not-eaten',
          severity: 'P0',
          title: '饿着没吃',
          evidence: `今天提醒饿 ${hungry} 次，「做过」里没有吃饭`,
          advice: '饿的提醒只发了不执行：查 act.mjs 的吃饭判定有没有被「找单/轨道」盖掉，吃饭要压过其它安排。',
        })
      }

      // ② 唤醒一直找不到会话：消息攒着叫不出人
      const offline = count(/owner-offline/)
      if (offline >= 3) {
        out.push({
          kind: 'wake-offline',
          severity: 'P1',
          title: '唤醒找不到会话',
          evidence: `今天「owner-offline」${offline} 次，消息只能攒着`,
          advice: 'owner.json 指着的会话不在了。要么让 master 重新 claim，要么唤醒挑对象时允许回落到最近活跃会话（别一直空转）。',
        })
      }

      // ③ 空转集中：一直「没有能直接做的事」，但轨道上明明有站
      const idle = count(/没有能直接做的事/)
      const track = count(/轨道第一站/)
      if (idle >= 20 && track === 0) {
        out.push({
          kind: 'idle-no-track',
          severity: 'P1',
          title: '空转却没排轨道',
          evidence: `空转 ${idle} 次，但一次「轨道第一站」都没排`,
          advice: '空转说明 compose 拼不出站（时段/已做过/优先级全被过滤）。查 track-blocks 的 window 和 doneToday 是不是把所有站都排掉了。',
        })
      }

      // ④ 车在充电却按轨道去钓鱼（2026-12-09 13:31 实际发生）
      const nowText = String(ev.nowText || '')
      const charging = /电动车[^\n]*在充电/.test(nowText)
      const wentFishing = count(/轨道第一站是钓鱼/)
      if (charging && wentFishing > 0) {
        out.push({
          kind: 'charge-vs-fish',
          severity: 'P1',
          title: '车在充电却去钓鱼',
          evidence: `今天「轨道第一站是钓鱼」${wentFishing} 次，而 world_now 显示电动车在充电`,
          advice: 'Y69：充电时跑不了外卖，就近上零工；轨道里 fish 的优先级要按车况动态降，不能写死比 work 高。',
        })
      }
      return out
    },
  }
}

/** 跑一轮（读 wake.json → 引擎 → 写回）。 */
export function evolveOnce({ yuyuDir, day, now = Date.now(), dryRun = false, force = false } = {}) {
  const statePath = path.join(yuyuDir, 'wake.json')
  const state = readJsonSafe(statePath, {})
  const subject = makeSubject(yuyuDir)
  // 2026-12-17 接有界闸：夜间这趟也走「白名单调参 → selftest → 绿写因果边 / 红回滚」，
  // 与 dsh-evolve 工具入口同一条路（auto-apply.mjs），不再绕过 selftest 和回滚。
  const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  return runBoundedEvolution({
    subject,
    state,
    day,
    now,
    dryRun,
    force,
    stateFile: statePath,
    selftest: { command: process.execPath, args: [path.join(pluginDir, 'selftest.mjs')], cwd: pluginDir },
    causalFile: path.join(os.homedir(), '.dsh', 'memory-index', 'causal.jsonl'),
    failuresFile: path.join(os.homedir(), '.dsh', 'evolve', 'failures.jsonl'),
  })
}

/** 回滚最近一次参数调整。 */
export function rollbackLast(yuyuDir, state, now = Date.now()) {
  const r = engineRollback(state, makeSubject(yuyuDir), now)
  if (r) {
    try { fs.writeFileSync(path.join(yuyuDir, 'wake.json'), JSON.stringify(state, null, 2), 'utf8') } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/evolve.mjs", e) }
  }
  return r
}

export default { PARAM_BOUNDS, ROUTINES, collect, makeSubject, evolveOnce, rollbackLast }
