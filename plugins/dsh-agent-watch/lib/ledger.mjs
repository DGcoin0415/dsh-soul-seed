// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * 子代理起止台账 + 中断检查（master 2026-11-29 定）。
 *
 * 规则：
 *   - 每次扫描新出现的子代理写一条 running + start；消失/跑完补 end + 状态；
 *   - 只要没有「结束」记录的，不管是中断、超时、崩溃、被重启杀掉、还是跑完没来得及
 *     写结束，一律算：台账里是 running、registry 里已经查不到（或有明确失败信号）→
 *     标 needs-decision、查原因、发通知，由主会话决定要不要重跑；
 *   - 绝不自动重派；
 *   - 同一个 run 只通知一次；
 *   - 全包 try/catch，失败只记日志，不崩插件、不写坏台账。
 *
 * 台账一行一条 JSON（追加写，读时同 id 后出现的覆盖先出现的）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const LEDGER_DEFAULTS = Object.freeze({
  enabled: true,
  stuckMin: 30,
  checkEverySec: 300,
  notify: true,
  rerunHint: true,
})

export const REASON_TYPES = Object.freeze(['loop', 'error', 'timeout', 'unknown'])

const MINUTE = 60_000
// 通知内容去重（2026-12-10 加）：同一条内容 6 小时内只发一次
const NOTICE_SEEN = new Map()
const NOTICE_DEDUPE_MS = 6 * 60 * MINUTE

/** 台账默认路径；可用环境变量 DSH_AGENT_WATCH_LEDGER 覆盖。 */
export function defaultLedgerPath() {
  const fromEnv = process.env.DSH_AGENT_WATCH_LEDGER
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return path.resolve(fromEnv.trim())
  return path.join(os.homedir(), '.dsh', 'agent-watch', 'runs.jsonl')
}

function expandPath(value) {
  if (value === '~') return os.homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(os.homedir(), value.slice(2))
  return path.resolve(value)
}

/** 配置规整：非法值退回缺省，不抛。 */
export function normalizeLedgerConfig(config = {}) {
  const raw = config !== null && typeof config === 'object' ? config : {}
  const stuck = Number(raw.stuckMin)
  const every = Number(raw.checkEverySec)
  const ledgerPath = typeof raw.ledgerPath === 'string' && raw.ledgerPath.trim() !== ''
    ? expandPath(raw.ledgerPath.trim())
    : defaultLedgerPath()
  return {
    enabled: raw.enabled !== false,
    stuckMin: Number.isFinite(stuck) && stuck > 0 ? stuck : LEDGER_DEFAULTS.stuckMin,
    checkEverySec: Number.isFinite(every) && every > 0 ? every : LEDGER_DEFAULTS.checkEverySec,
    notify: raw.notify !== false,
    rerunHint: raw.rerunHint !== false,
    ledgerPath,
  }
}

function warn(logger, message, error) {
  try {
    logger?.warn?.(`dsh-agent-watch: ledger ${message}${error === undefined ? '' : `: ${error?.message ?? error}`}`)
  } catch {
    // 记日志失败也不能影响台账
  }
}

function iso(ms) {
  return new Date(ms).toISOString()
}

/** 原因前缀 → 类型；兼容没写前缀的老记录。 */
export function reasonTypeOf(record) {
  if (record === null || typeof record !== 'object') return 'unknown'
  const match = /^\[(loop|error|timeout|unknown)\]/.exec(String(record.reason ?? ''))
  if (match) return match[1]
  if (record.loopHint === true) return 'loop'
  return 'unknown'
}

function ageMs(record, now) {
  const start = Date.parse(record?.start ?? '')
  return Number.isFinite(start) ? Math.max(0, now - start) : 0
}

function minutesText(ms) {
  const minutes = Math.max(0, Math.round(ms / MINUTE))
  return minutes
}

/** 给「上次断在哪」提炼一句话：优先证据里的错误行，其次原因详情。 */
function brokenAtText(record) {
  const ev = record?.lastEvidence
  if (ev !== null && typeof ev === 'object') {
    const lines = Array.isArray(ev.errorLines) ? ev.errorLines.filter((line) => typeof line === 'string' && line.trim()) : []
    if (lines.length > 0) {
      const line = lines[0].trim().replace(/\s+/g, ' ').slice(0, 160)
      return `最后错误行：${line}`
    }
    if (Number.isFinite(ev.exitCode)) return `退出码 ${ev.exitCode}`
    if (ev.restarted === true) return 'DSH 重启过，疑似被翻身/重启杀掉'
    if (typeof ev.lastLogLine === 'string' && ev.lastLogLine.trim()) {
      return `最后日志：${ev.lastLogLine.trim().replace(/\s+/g, ' ').slice(0, 160)}`
    }
  }
  const detail = String(record?.reason ?? '').replace(/^\[(loop|error|timeout|unknown)\]\s*/, '').trim()
  return detail !== '' ? detail : '没拿到退出码/日志，断点不明'
}

/** 建议改法：重跑绝不允许原样再来一遍。 */
export function suggestRerun(type, rerunHint = true) {
  if (!rerunHint) return '未开启 rerunHint：先人工确认断点，别直接照原样跑'
  switch (type) {
    case 'loop':
      return '别原样重跑：把反复重试的那条命令/那处改法拆开，先定位循环条件，换参数或换实现再跑，先小步验证'
    case 'error':
      return '别原样重跑：按最后错误行定位，修掉失败那步再跑，别重复同一条命令'
    case 'timeout':
      return '别原样重跑：把任务拆小、加超时和进度日志，分段跑，别整段再来'
    default:
      return '别原样重跑：先看它最后动过的文件和日志确认断点，换一种跑法（拆小/加日志/换入口）再试'
  }
}

/** 通知正文：三样必须都在（上次原因 / 是否循环 / 建议改法）。 */
export function buildNotice(record, config) {
  const cfg = config ?? LEDGER_DEFAULTS
  const type = reasonTypeOf(record)
  const isLoop = type === 'loop' ? '是' : '否'
  const minutes = minutesText(ageMs(record, Date.now()))
  const name = record?.name ?? record?.id ?? '未知子代理'
  const startMs = Date.parse(record?.start ?? '')
  const startedAt = Number.isFinite(startMs) ? iso(startMs).slice(11, 19) : '未知'
  const lines = [
    `[子代理台账] 子代理「${name}」有开始、没结束记录：开始 ${startedAt}，已跑 ${minutes} 分钟，状态 needs-decision。`,
    `上次原因：${type}（${brokenAtText(record)}）｜是否循环：${isLoop}｜建议改法：${suggestRerun(type, cfg.rerunHint)}`,
    '咱不自动重跑，等你看了这三样再决定。',
  ]
  return lines.join('\n')
}

/**
 * 建台账。
 * @param {object} options
 * @param {object} [options.config] normalizeLedgerConfig 的结果
 * @param {() => number} [options.now]
 * @param {(record: object) => Promise<boolean>|boolean} [options.notify] 发通知；false 表示没发出去
 * @param {(record: object) => Promise<object|null>|object|null} [options.evidence] 查中断证据
 * @param {object} [options.logger]
 */
export function createLedger({
  config = normalizeLedgerConfig({}),
  now = Date.now,
  notify = async () => false,
  evidence = async () => null,
  logger = undefined,
} = {}) {
  const cfg = config
  /** id -> record，后写覆盖先写 */
  const records = new Map()
  let lastNotifyAt = null
  let lastError = null
  let loaded = false

  function ensureFile() {
    try {
      fs.mkdirSync(path.dirname(cfg.ledgerPath), { recursive: true })
      if (!fs.existsSync(cfg.ledgerPath)) fs.writeFileSync(cfg.ledgerPath, '', 'utf8')
      return true
    } catch (error) {
      lastError = error?.message ?? String(error)
      warn(logger, `初始化失败（${cfg.ledgerPath}）`, error)
      return false
    }
  }

  function load() {
    if (loaded) return
    loaded = true
    if (!ensureFile()) return
    let text = ''
    try {
      text = fs.readFileSync(cfg.ledgerPath, 'utf8')
    } catch (error) {
      lastError = error?.message ?? String(error)
      warn(logger, '读旧台账失败', error)
      return
    }
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (trimmed === '') continue
      try {
        const record = JSON.parse(trimmed)
        if (record !== null && typeof record === 'object' && typeof record.id === 'string') {
          records.set(record.id, record)
        }
      } catch {
        // 坏行跳过，不挡后面
      }
    }
  }

  function append(record) {
    try {
      fs.mkdirSync(path.dirname(cfg.ledgerPath), { recursive: true })
      fs.appendFileSync(cfg.ledgerPath, `${JSON.stringify(record)}\n`, 'utf8')
    } catch (error) {
      lastError = error?.message ?? String(error)
      warn(logger, `写台账失败（${record?.id}）`, error)
    }
  }

  /** 改一条记录并落盘（追加一行）。 */
  function commit(record) {
    records.set(record.id, record)
    append(record)
    return record
  }

  async function safeEvidence(record) {
    if (typeof evidence !== 'function') return null
    try {
      const value = await evidence(record)
      return value !== null && typeof value === 'object' ? value : null
    } catch (error) {
      warn(logger, `查证据失败（${record?.id}）`, error)
      return null
    }
  }

  async function announce(record) {
    if (!cfg.notify || record.notifiedAt) return false
    let sent = false
    let text = ''
    try {
      text = buildNotice(record, cfg)
      // 2026-12-10 修：同一条内容（数字归一化后）6 小时内只发一次，防止同一件事连发好几遍
      const key = String(text).replace(/\d+/g, '#')
      const seenAt = NOTICE_SEEN.get(key)
      if (seenAt && now() - seenAt < NOTICE_DEDUPE_MS) {
        record.notifiedAt = iso(now())
        append(record)
        return false
      }
      NOTICE_SEEN.set(key, now())
      if (NOTICE_SEEN.size > 500) {
        const oldest = NOTICE_SEEN.keys().next().value
        NOTICE_SEEN.delete(oldest)
      }
      sent = (await notify(record, text)) !== false
    } catch (error) {
      lastError = error?.message ?? String(error)
      warn(logger, '发通知失败', error)
      return false
    }
    if (!sent) return false
    const at = iso(now())
    record.notifiedAt = at
    lastNotifyAt = at
    append(record)
    return true
  }

  function startRecord(item, sinceMs) {
    const child = item?.child ?? {}
    const at = Number.isFinite(sinceMs) ? sinceMs : now()
    return {
      id: String(child.id),
      name: String(child.name ?? child.label ?? child.id),
      desc: String(child.label ?? child.description ?? child.name ?? child.id),
      start: iso(at),
      end: null,
      status: 'running',
      lastCheck: iso(now()),
      reason: '',
      agentId: String(child.id),
      parentId: String(item?.parentId ?? ''),
      rootId: String(item?.rootId ?? ''),
    }
  }

  async function finalize(record, { status, detail }) {
    record.end = iso(now())
    record.status = status
    record.lastCheck = record.end
    record.reason = detail === '' ? record.reason : detail
    const ev = await safeEvidence(record)
    if (ev) record.lastEvidence = ev
    if (status === 'failed' && !String(record.reason).startsWith('[')) {
      record.reason = `[error] ${record.reason || '运行失败，没拿到更多信息'}`
    }
    return commit(record)
  }

  /**
   * 一轮对账。
   * @param {Array<{parentId:string,rootId?:string,child:object,run:{running?:boolean,since?:number}}>} items
   * @param {{sweep?: boolean}} [options] sweep=false 表示这轮没读全，不做「消失」判定
   */
  async function sync(items, options = {}) {
    load()
    if (!cfg.enabled) return { added: 0, closed: 0, decisions: 0, records: records.size }
    const result = { added: 0, closed: 0, decisions: 0, records: records.size }
    const seen = new Set()
    const at = now()
    try {
      for (const item of Array.isArray(items) ? items : []) {
        const child = item?.child
        if (child === null || typeof child !== 'object' || typeof child.id !== 'string') continue
        seen.add(child.id)
        const running = item?.run?.running === true
        let record = records.get(child.id)
        if (record !== undefined && record.status !== 'running') record = undefined

        if (running) {
          const sinceMs = Number.isFinite(item?.run?.since) ? item.run.since : undefined
          if (record === undefined) {
            const created = startRecord(item, sinceMs)
            commit(created)
            result.added += 1
            record = created
          } else {
            if (Number.isFinite(sinceMs) && Number.isFinite(Date.parse(record.start)) && Math.abs(Date.parse(record.start) - sinceMs) > 1000) {
              // 同一个 id 又开了一轮：旧记录补结束，再起新的一条。
              await finalize(record, { status: 'done', detail: '[unknown] 同一 id 重新开跑，旧记录按结束处理' })
              const created = startRecord(item, sinceMs)
              commit(created)
              result.added += 1
              record = created
            }
            record.rootId = String(item?.rootId ?? record.rootId ?? '')
            record.parentId = String(item?.parentId ?? record.parentId ?? '')
            // 心跳别每轮都追加一行：同一轮里改了 lastCheck 也只在隔了 60s 后再落一次。
            const prevCheck = Date.parse(record.lastCheck ?? '')
            if (!Number.isFinite(prevCheck) || at - prevCheck >= 60_000) {
              record.lastCheck = iso(at)
              append(record)
            }
          }
          continue
        }

        // 明确没在跑：有失败信号就 failed，否则 done。
        const ev = await safeEvidence(record ?? { id: child.id, name: child.name, start: iso(at) })
        const hasError = ev?.failed === true || (Array.isArray(ev?.errorLines) && ev.errorLines.length > 0)
        if (record === undefined) {
          // 首轮就看到一个已经结束的：补一条完整记录，免得漏账。
          const created = startRecord(item, Number.isFinite(item?.run?.since) ? item.run.since : at)
          created.start = iso(Math.min(at, Number.isFinite(item?.run?.since) ? item.run.since : at))
          created.status = hasError ? 'failed' : 'done'
          created.end = iso(at)
          created.reason = hasError ? '[error] 首次扫描时已结束，带失败信号' : '[unknown] 首次扫描时已结束'
          if (ev) created.lastEvidence = ev
          commit(created)
          result.closed += 1
          continue
        }
        const status = hasError ? 'failed' : 'done'
        const detail = hasError ? '[error] 结束前有失败信号' : '[unknown] 正常结束（没等到结束标记）'
        await finalize(record, { status, detail })
        result.closed += 1
      }

      if (options.sweep !== false) {
        for (const record of [...records.values()]) {
          if (record.status !== 'running') continue
          if (seen.has(record.id)) continue
          // 没有结束记录、这轮又查不到它：不论跑多久都算，被重启杀掉这种最容易悄悄断。
          const ev = await safeEvidence(record)
          record.lastEvidence = ev ?? record.lastEvidence ?? null
          record.lastCheck = iso(at)
          const age = ageMs(record, at)
          // 超过 24 小时的「没结束」记录不再当活处理，也不反复推：
          // 这种多半是重启/测试留下的死记录，每次都报会把 master 烦死（2026-11-30 教训）。
          const ABANDON_MS = 24 * 60 * MINUTE
          if (age > ABANDON_MS) {
            record.status = 'abandoned'
            record.end = record.end ?? iso(at)
            record.reason = `[abandoned] 超过 24 小时没结束，按死记录处理（原状态 ${record.status}）`
            commit(record)
            result.abandoned = (result.abandoned || 0) + 1
            continue
          }
          const type = classify(record, ev, age, cfg.stuckMin)
          record.status = 'needs-decision'
          record.end = null
          record.reason = `[${type}] ${brokenAtText(record)}`
          commit(record)
          result.decisions += 1
          // 报一条事件给联想插件；因/果/标签由它的规则表决定。
          void (async () => {
            try {
              const { recordEvent } = await import('../../../lib/causal-client.mjs')
              const what = type === 'loop' ? '循环' : type === 'timeout' ? '超时没结束' : '失联'
              await recordEvent({ kind: 'watch.kill', title: `子代理${what}「${record.name || record.id}」`, source: `agent-watch:${record.id || ''}` })
            } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-agent-watch/lib/ledger.mjs", e) }
          })()
          await announce(record)
        }
      }
      result.records = records.size
      return result
    } catch (error) {
      lastError = error?.message ?? String(error)
      warn(logger, '对账异常', error)
      return { ...result, error: lastError }
    }
  }

  function classify(record, ev, age, stuckMin) {
    if (ev?.loop === true || record?.loopHint === true) return 'loop'
    const lines = Array.isArray(ev?.errorLines) ? ev.errorLines : []
    if (ev?.failed === true || lines.length > 0) return 'error'
    if (age >= stuckMin * MINUTE) return 'timeout'
    return 'unknown'
  }

  function snapshot() {
    load()
    const all = [...records.values()]
    return {
      records: all,
      count: all.length,
      running: all.filter((record) => record.status === 'running').length,
      needsDecision: all.filter((record) => record.status === 'needs-decision').length,
      lastNotifyAt,
      lastError,
      ledgerPath: cfg.ledgerPath,
    }
  }

  return { sync, snapshot, records, config: cfg, load }
}
