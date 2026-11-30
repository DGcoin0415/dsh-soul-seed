/**
 * 看护核心：纯逻辑，时钟、子代理列表、运行状态、提醒动作全部可注入，
 * 自测时不用真的等 20 分钟。
 *
 * 判定规则：
 *   - 只看“真实运行中”的子代理：readRun() 返回 running !== true（跑完 / 失败 /
 *     被杀 / 状态已 idle）一律当没在跑，并且把它的提醒记录清掉；
 *   - 运行时长用本轮打开时的 since 算，now() - since >= slowMs 才算超时；
 *   - 同一次连续运行（同一个 since）只提醒一次，避免每 2 分钟刷屏；
 *   - 子代理重新开一轮（since 变了）后再次超时，可以再提醒一次。
 */

export const DEFAULTS = Object.freeze({
  intervalMs: 120_000,
  slowMinutes: 13,
})

const MIN_INTERVAL_MS = 10_000

/** 把行配置规整成可用的数值；非法值退回默认值。 */
export function normalizeConfig(config = {}) {
  const interval = Number(config.intervalMs)
  const intervalMinutes = Number(config.intervalMinutes)
  const slow = Number(config.slowMinutes)
  const intervalMs = Number.isFinite(intervalMinutes) && intervalMinutes > 0
    ? Math.floor(intervalMinutes * 60_000)
    : Number.isFinite(interval) && interval >= MIN_INTERVAL_MS
      ? Math.floor(interval)
      : DEFAULTS.intervalMs
  return {
    enabled: config.enabled !== false,
    intervalMs: Math.max(MIN_INTERVAL_MS, intervalMs),
    slowMinutes: Number.isFinite(slow) && slow > 0 ? slow : DEFAULTS.slowMinutes,
    slowMs: (Number.isFinite(slow) && slow > 0 ? slow : DEFAULTS.slowMinutes) * 60_000,
  }
}

function warn(logger, message, error) {
  try {
    logger?.warn?.(`dsh-agent-watch: ${message}${error === undefined ? '' : `: ${error?.message ?? error}`}`)
  } catch {
    // 记日志本身失败也不能影响看护
  }
}

/**
 * 建一个看护器。
 * @param {object} options
 * @param {() => number} [options.now] 可注入时钟（毫秒）
 * @param {number} options.slowMs 超时阈值（毫秒）
 * @param {() => Promise<object[]>|object[]} options.listParents 活着的会话（每个带 id）
 * @param {(parentId: string) => Promise<object[]>|object[]} options.listChildren 该会话的直接子代理条目（带 id / name / mode）
 * @param {(parentId: string, child: object) => Promise<{running: boolean, since?: number}>|{running: boolean, since?: number}} options.readRun 读子代理真实运行状态和本轮开始时间
 * @param {(parent: object, child: object, info: {elapsedMs: number, since: number}) => Promise<boolean>|boolean} options.remind 给父会话提一条醒
 * @param {(scan: {at:number, complete:boolean, items:Array<{parentId:string, child:object, run:object}>}) => Promise<void>|void} [options.onScan] 每轮把观察到的子代理交给台账；complete=false 表示这轮有读失败
 * @param {object} [options.logger]
 */
export function createWatcher({
  now = Date.now,
  slowMs,
  listParents,
  listChildren,
  readRun,
  remind,
  onScan,
  logger = undefined,
}) {
  if (!Number.isFinite(slowMs) || slowMs <= 0) throw new TypeError('slowMs must be a positive number')
  for (const [name, fn] of Object.entries({ listParents, listChildren, readRun, remind })) {
    if (typeof fn !== 'function') throw new TypeError(`${name} must be a function`)
  }
  if (onScan !== undefined && typeof onScan !== 'function') throw new TypeError('onScan must be a function')

  /** key = 父会话::子代理；value = 已被提醒过的那一轮 since */
  const reminded = new Map()
  let busy = false

  const settle = async (value) => await value

  /**
   * 跑一轮检查。并发调用时后到的直接跳过，避免同一个提醒发两遍。
   * @returns {Promise<{checked:number, running:number, slow:number, reminded:object[], errors:number, skipped?:string}>}
   */
  async function checkOnce() {
    if (busy) return { checked: 0, running: 0, slow: 0, reminded: [], errors: 0, skipped: 'busy' }
    busy = true
    const result = { checked: 0, running: 0, slow: 0, reminded: [], errors: 0 }
    /** 这一轮观察到的全部本地子代理（含已停的），交给台账对账 */
    const observed = []
    try {
      const parents = await settle(listParents())
      const parentIds = new Set()
      for (const parent of Array.isArray(parents) ? parents : []) {
        if (parent === null || typeof parent !== 'object' || typeof parent.id !== 'string') continue
        parentIds.add(parent.id)
        let children
        try {
          children = await settle(listChildren(parent.id))
        } catch (error) {
          result.errors += 1
          warn(logger, `读子代理列表失败（父会话 ${parent.id}）`, error)
          continue
        }
        const seen = new Set()
        for (const child of Array.isArray(children) ? children : []) {
          if (child === null || typeof child !== 'object' || typeof child.id !== 'string') continue
          // external / unknown 没有本地子会话可看，跳过。
          if (child.mode === 'external' || child.mode === 'unknown') continue
          result.checked += 1
          const key = `${parent.id}::${child.id}`
          let run
          try {
            run = await settle(readRun(parent.id, child))
          } catch (error) {
            result.errors += 1
            warn(logger, `读子代理运行状态失败（${key}）`, error)
            continue
          }
          if (run === null || run === undefined || run.running !== true) {
            // 跑完 / 失败 / 被杀 / 已 idle：这一轮不再提醒，也清掉旧记录。
            reminded.delete(key)
            observed.push({ parentId: parent.id, child, run: run ?? {} })
            continue
          }
          observed.push({ parentId: parent.id, child, run })
          seen.add(key)
          result.running += 1
          if (!Number.isFinite(run.since)) continue
          const elapsedMs = now() - run.since
          if (elapsedMs < slowMs) continue
          result.slow += 1
          if (reminded.get(key) === run.since) continue
          // 先记下再发，发失败再放回去重试，保证不会因为重入发两遍。
          reminded.set(key, run.since)
          try {
            const sent = await settle(remind(parent, child, { elapsedMs, since: run.since }))
            if (sent === false) {
              reminded.delete(key)
              continue
            }
            result.reminded.push({
              parentId: parent.id,
              childId: child.id,
              name: child.name ?? child.label ?? child.id,
              elapsedMs,
            })
          } catch (error) {
            reminded.delete(key)
            result.errors += 1
            warn(logger, `提醒父会话失败（${key}）`, error)
          }
        }
        // 这一轮没在跑的子代理，提醒记录已经在上面删掉了；这里清理彻底消失的。
        for (const key of reminded.keys()) {
          if (key.startsWith(`${parent.id}::`) && !seen.has(key)) reminded.delete(key)
        }
      }
      // 父会话自己没了，记录也别留着。
      for (const key of reminded.keys()) {
        const parentId = key.slice(0, key.indexOf('::'))
        if (!parentIds.has(parentId)) reminded.delete(key)
      }
      if (typeof onScan === 'function') {
        try {
          await settle(onScan({ at: now(), complete: result.errors === 0, items: observed }))
        } catch (error) {
          // 台账出错不能影响看护主流程
          result.errors += 1
          warn(logger, '对账台账失败', error)
        }
      }
      return result
    } finally {
      busy = false
    }
  }

  return { checkOnce, reminded }
}
