/**
 * dsh-evolve · 配置化主体（2026-12-09 master 定：不一定只干鱼世界的事）
 *
 * 除了代码注册的主体，还能只写一段 JSON 就接一个新主体——不用改插件、不用重启：
 *   ~/.dsh/evolve/subjects.json
 *   {
 *     "subjects": [
 *       {
 *         "name": "notify",
 *         "title": "推送",
 *         "stateFile": "C:/Users/x/.dsh/notify/state.json",
 *         "logFiles": ["C:/Users/x/.dsh/notify/log/boot.log"],
 *         "dayFilter": true,
 *         "paramBounds": { "gapMin": [2, 15] },
 *         "configPath": "config",
 *         "historyKey": "evolveHistory",
 *         "markerKey": "lastEvolveDay",
 *         "stateDir": "C:/Users/x/.dsh/notify/state",
 *         "suggestFile": "C:/Users/x/.dsh/im/shared/资料/进化建议-推送.md",
 *         "patterns": { "idle": ["空转"], "cmdFail": ["失败"] },
 *         "routines": [{ "name": "早报", "test": "早报" }],
 *         "didRegex": "做过\\s*([^\\n]*)",
 *         "visitedRegex": "到过\\s*([^\\n]*)",
 *         "ledgerFile": "C:/Users/x/.dsh/notify/state/ledger.jsonl"
 *       }
 *     ]
 *   }
 *
 * 只写 JSON 的主体：没有 diagnoseExtra，也不会碰代码，全靠通用诊断。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const SUBJECTS_FILE = path.join(os.homedir(), '.dsh', 'evolve', 'subjects.json')

function readJsonSafe(p, dflt) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return dflt }
}
function readLinesSafe(p) {
  try { return fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean) } catch { return [] }
}
function getPath(obj, dotted) {
  if (!dotted) return obj
  return String(dotted).split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj)
}

/** 把一个配置条目变成引擎认识的主体适配器。 */
export function subjectFromConfig(cfg = {}) {
  const name = String(cfg.name || '').trim()
  if (!name) return null
  const bounds = {}
  for (const [k, v] of Object.entries(cfg.paramBounds || {})) {
    if (Array.isArray(v) && v.length === 2 && v.every((x) => Number.isFinite(Number(x)))) bounds[k] = [Number(v[0]), Number(v[1])]
  }
  const routines = (Array.isArray(cfg.routines) ? cfg.routines : [])
    .filter((r) => r && r.name && r.test)
    .map((r) => ({ name: String(r.name), test: new RegExp(String(r.test)) }))

  return {
    name: String(cfg.title || name),
    paramBounds: bounds,
    historyKey: String(cfg.historyKey || 'evolveHistory'),
    markerKey: String(cfg.markerKey || 'lastEvolveDay'),
    routines,
    stateDir: cfg.stateDir || '',
    suggestFile: cfg.suggestFile || '',
    expectLedger: cfg.expectLedger ? new RegExp(String(cfg.expectLedger)) : undefined,
    patterns: cfg.patterns && typeof cfg.patterns === 'object' ? cfg.patterns : undefined,
    // 2026-12-17：配置主体也可配 selftest（字符串命令或 {command,args,cwd}）；没配的白名单改动会被回滚
    selftest: cfg.selftest || undefined,
    collect: ({ day, now = Date.now() }) => {
      const logLines = (Array.isArray(cfg.logFiles) ? cfg.logFiles : [])
        .flatMap((f) => readLinesSafe(f))
        .filter((l) => (cfg.dayFilter === false ? true : l.includes(day)))
      const state = readJsonSafe(cfg.stateFile, {})
      const nowText = String(cfg.nowTextPath ? getPath(state, cfg.nowTextPath) : state.lastNowText || '')
      const did = cfg.didRegex ? (nowText.match(new RegExp(cfg.didRegex)) || [])[1] || '' : ''
      const visited = cfg.visitedRegex ? (nowText.match(new RegExp(cfg.visitedRegex)) || [])[1] || '' : ''
      const ledger = cfg.ledgerFile
        ? readLinesSafe(cfg.ledgerFile)
            .map((l) => { try { return JSON.parse(l) } catch { return null } })
            .filter((r) => r && (cfg.dayFilter === false ? true : String(r.at || '').slice(0, 10) === day))
        : []
      return { day, now, logLines, ledger, state, plan: readJsonSafe(cfg.planFile, {}), incidents: [], nowText, visited, did }
    },
    /** 引擎要求 state.config 是参数所在对象；配置里可以指到嵌套路径。 */
    configPath: cfg.configPath || '',
  }
}

/** 读配置里的所有主体（enabled !== false 才返回）。 */
export function loadConfigSubjects(file = SUBJECTS_FILE, { includeDisabled = false } = {}) {
  const db = readJsonSafe(file, { subjects: [] })
  const list = Array.isArray(db?.subjects) ? db.subjects : []
  return list
    .filter((c) => c && (includeDisabled || c.enabled !== false))
    .map(subjectFromConfig)
    .filter(Boolean)
}

/** 读一个主体的状态（考虑 configPath）。 */
export function readStateFor(entry, cfg) {
  const state = readJsonSafe(entry.stateFile, {})
  return state
}

export default { SUBJECTS_FILE, subjectFromConfig, loadConfigSubjects, readStateFor }
