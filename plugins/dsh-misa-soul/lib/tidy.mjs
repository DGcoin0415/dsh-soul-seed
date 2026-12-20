// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

// 修枝：把长得太乱的地方收拾一下——翻叶只留近的，落叶把太旧的归档，索引重建。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { buildIndex, longDir, soulDir } from './rag.mjs'
import { atomicWrite } from './atomic.mjs'

// 找得到 node 就用 node；找不到就把自己（DSH 的 exe）当 node 使，别再写死某个人的路径。
export function resolveNode() {
  if (process.env.DSH_NODE && fs.existsSync(process.env.DSH_NODE)) {
    return { exe: process.env.DSH_NODE, env: process.env }
  }
  try {
    const runtimeRoot = path.join(os.homedir(), '.dsh', 'dsh-runtimes')
    for (const d of fs.readdirSync(runtimeRoot)) {
      const cand = path.join(runtimeRoot, d, 'dependencies', 'node', 'bin', process.platform === 'win32' ? 'node.exe' : 'node')
      if (fs.existsSync(cand)) return { exe: cand, env: process.env }
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/tidy.mjs", e) }
  return { exe: process.execPath, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }
}

const KEEP_TURN_LINES = 200
const ARCHIVE_DAYS = 45

/** 落叶（长文）目录，兼容旧名「长文」。 */
export function leavesDir() {
  const base = path.join(soulDir(), 'shared')
  const modern = path.join(base, '落叶')
  const legacy = path.join(base, '长文')
  if (fs.existsSync(modern)) return modern
  if (fs.existsSync(legacy)) return legacy
  return modern
}

export async function tidy({ log = () => {} } = {}) {
  const base = soulDir()
  const report = { trimmed: 0, archived: 0, reindexed: 0 }

  // 2026-12-17：压缩调用的输出原来被 stdio:'ignore' 吞掉，连挂两天只剩一句 Command failed。
  // 统一走 runEnc：收 stdout/stderr 写 tidy-enc.log，超时提到 10 分钟；失败仍照原样抛给外层 catch。
  const encLogFile = path.join(base, 'tidy-enc.log')
  const appendEncLog = (text) => {
    try { fs.appendFileSync(encLogFile, text, 'utf8') } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/tidy.mjs", e) }
  }
  const runEnc = (nodeExe, args, nodeEnv, label) => {
    const t0 = Date.now()
    try {
      const out = execFileSync(nodeExe, args, { cwd: base, timeout: 600000, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, env: nodeEnv })
      appendEncLog(`[${new Date().toISOString()}] ${label} OK ${Date.now() - t0}ms args=${args.join(' ')}
${String(out || '').slice(-4000)}
`)
      return true
    } catch (e) {
      const so = String(e?.stdout || '')
      if (so.includes('没有要压的文件')) {
        appendEncLog(`[${new Date().toISOString()}] ${label} SKIP ${Date.now() - t0}ms（没有要压的文件，空跑）
`)
        return false
      }
      appendEncLog(`[${new Date().toISOString()}] ${label} FAIL ${Date.now() - t0}ms args=${args.join(' ')}
ERR=${e?.message ?? e}
STDOUT=${String(e?.stdout || '').slice(-3000)}
STDERR=${String(e?.stderr || '').slice(-3000)}
`)
      // 2026-12-17：失败也外发一条——只写日志没人看（压缩连挂两天就是这么过的）。
      try {
        const box = path.join(base, '.notify-outbox')
        fs.mkdirSync(box, { recursive: true })
        fs.writeFileSync(path.join(box, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`),
          JSON.stringify({ text: `压缩失败：${label}（详见 im/tidy-enc.log）`, source: 'tidy', session: '' }), 'utf8')
      } catch (e2) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/tidy.mjs", e2) }
      throw e
    }
  }

  // 1. 翻叶太长就截断
  const turnFile = path.join(base, 'shared', '翻叶.md')
  try {
    const lines = fs.readFileSync(turnFile, 'utf8').split('\n').filter((l) => l.trim())
    if (lines.length > KEEP_TURN_LINES) {
      const head = '# 翻叶（最近用过的记忆，新的在后）\n'
      fs.writeFileSync(turnFile, head + '\n' + lines.slice(-KEEP_TURN_LINES).join('\n') + '\n', 'utf8')
      report.trimmed = lines.length - KEEP_TURN_LINES
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/tidy.mjs", e) }

  // 2. 落叶里太久没动过的归档到 落叶/旧/
  const dir = leavesDir()
  const oldDir = path.join(dir, '旧')
  try {
    const cutoff = Date.now() - ARCHIVE_DAYS * 86400_000
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.md')) continue
      const full = path.join(dir, f)
      const st = fs.statSync(full)
      if (st.mtimeMs < cutoff) {
        fs.mkdirSync(oldDir, { recursive: true })
        fs.renameSync(full, path.join(oldDir, f))
        report.archived += 1
      }
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/tidy.mjs", e) }

  // 3. 日志别长成一座山：wake.log 只留最后 2000 行
  try {
    const wakeLog = path.join(base, 'wake.log')
    if (fs.existsSync(wakeLog)) {
      const lines = fs.readFileSync(wakeLog, 'utf8').split('\n')
      if (lines.length > 4000) {
        fs.writeFileSync(wakeLog, lines.slice(-2000).join('\n'), 'utf8')
        report.trimmed += lines.length - 2000
      }
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/tidy.mjs", e) }

  // 4. 心情：按半衰期重算一遍，写回 mood.md（没变会自己跳过）
  try {
    const { exe: nodeExe, env: nodeEnv } = resolveNode()
    const syncMood = [path.join(base, 'sync-mood.mjs'), path.join(base, 'tools', '17-mood', 'sync-mood.mjs')].find((p) => fs.existsSync(p))
    if (nodeExe && syncMood && fs.existsSync(nodeExe)) {
      execFileSync(nodeExe, [syncMood], { cwd: base, timeout: 120000, stdio: 'ignore', env: nodeEnv })
      report.mood = true
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/tidy.mjs", e) }

  // 4.5 状态页：手头没完的（从任务表）、跟人（从账本）两块自动刷，其余留手写
  try {
    const { exe: nodeExe, env: nodeEnv } = resolveNode()
    const upd = path.join(base, 'now-update.mjs')
    if (fs.existsSync(nodeExe) && fs.existsSync(upd)) {
      execFileSync(nodeExe, [upd], { cwd: base, timeout: 60000, stdio: 'ignore', env: nodeEnv })
      report.now = true
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/tidy.mjs", e) }

  // 4.6 到期扫描（2026-12-17）：任务/承诺到期项写 state/due-today.json，供状态页与告警读。
  // 12-01 那条「妹妹米发消息要回（到期：今天）」在表里挂了 16 天没人发现，就缺这一步。
  try {
    const { exe: nodeExe, env: nodeEnv } = resolveNode()
    const due = path.join(base, 'due-scan.mjs')
    if (fs.existsSync(nodeExe) && fs.existsSync(due)) {
      execFileSync(nodeExe, [due, '--quiet'], { cwd: base, timeout: 30000, stdio: 'ignore', env: nodeEnv })
      report.due = true
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/tidy.mjs", e) }

  // 5. 日档：把昨天 master 说的话落一份（当天已经有就跳过，不覆盖手动记录）
  try {
    const { exe: nodeExe, env: nodeEnv } = resolveNode()
    const daily = path.join(base, 'memory-daily.mjs')
    if (fs.existsSync(nodeExe) && fs.existsSync(daily)) {
      execFileSync(nodeExe, [daily], { cwd: base, timeout: 60000, stdio: 'ignore', env: nodeEnv })
      report.daily = true
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/tidy.mjs", e) }

  // 5.5 提炼 v2（2026-12-07 master 定）：修复对 / 偏好 / 开放问题 / 技能卡 / 实体 / 专题
  try {
    const { exe: nodeExe, env: nodeEnv } = resolveNode()
    const distill = path.join(base, 'memory-distill-v2.mjs')
    if (fs.existsSync(nodeExe) && fs.existsSync(distill)) {
      execFileSync(nodeExe, [distill, '--days', '7'], { cwd: base, timeout: 120000, stdio: 'ignore', env: nodeEnv })
      report.distill = true
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/tidy.mjs", e) }

  // 6. 摘要目录重建（几乎不花钱，就是扫一遍文件头）
  try {
    const { exe: nodeExe, env: nodeEnv } = resolveNode()
    const memIdx = path.join(base, 'memory-index.mjs')
    if (fs.existsSync(nodeExe) && fs.existsSync(memIdx)) execFileSync(nodeExe, [memIdx], { cwd: base, timeout: 60000, stdio: 'ignore', env: nodeEnv })
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/tidy.mjs", e) }

  // 6.5 归档页编码压缩（2026-12-07 定）：7 天前的每日归档页走字典编码 + zstd，
  //     自检不过会保留原文件（enc-compress 自己保证）。解码：node enc-read.mjs <日期>.enc.zst
  try {
    const { exe: nodeExe, env: nodeEnv } = resolveNode()
    const enc = path.join(base, 'enc-compress.mjs')
    const arch = path.join(base, 'shared', '归档')
    if (fs.existsSync(nodeExe) && fs.existsSync(enc) && fs.existsSync(arch)) {
      runEnc(nodeExe, [enc, '--dir', arch, '--min-age-days', '7'], nodeEnv, '归档页-7天以上')
      runEnc(nodeExe, [enc, '--dir', arch, '--readable', '--min-age-days', '1', '--max-age-days', '7'], nodeEnv, '归档页可读版-1到7天')
      // 2026-12-14 定：满 30 天的 .enc.zst 按月份打 zip（归档压缩/归档-YYYYMM.zip），脚本自己删散件
      const zipper = path.join(base, 'zip-old-zst.mjs')
      if (fs.existsSync(zipper)) {
        execFileSync(nodeExe, [zipper], { cwd: base, timeout: 600000, stdio: 'ignore', env: nodeEnv })
      }
      report.encoded = true
    }
  } catch (e) {
    log('归档页编码压缩失败：' + (e?.message ?? e))
  }

  // 6.6 纯聊天（2026-12-07 定）：从归档页抽出「master 说的 + 米萨回的」写到 shared/聊天/
  try {
    const { exe: nodeExe, env: nodeEnv } = resolveNode()
    const chat = path.join(base, 'chat-only.mjs')
    if (fs.existsSync(nodeExe) && fs.existsSync(chat)) {
      execFileSync(nodeExe, [chat, '--days', '3'], { cwd: base, timeout: 120000, stdio: 'ignore', env: nodeEnv })
      report.chat = true
    }
  } catch (e) {
    log('纯聊天提炼失败：' + (e?.message ?? e))
  }

  // 5.6 归档细节提炼（2026-12-07 定）：把 11 月归档提炼再细化一层，只留事实不丢语义
  try {
    const { exe: nodeExe, env: nodeEnv } = resolveNode()
    const dd = path.join(base, 'distill-details.mjs')
    if (fs.existsSync(nodeExe) && fs.existsSync(dd)) {
      execFileSync(nodeExe, [dd], { cwd: base, timeout: 300000, stdio: 'ignore', env: nodeEnv })
      // 细节页很大，生成完立刻编码压缩（检索层会自动解）
      const detailFile = path.join(base, 'shared', '记忆', '提炼', '归档细节.md')
      const encFile = path.join(base, 'enc-compress.mjs')
      if (fs.existsSync(detailFile) && fs.existsSync(encFile)) {
        try { execFileSync(nodeExe, [encFile, detailFile], { cwd: base, timeout: 120000, stdio: 'ignore', env: nodeEnv }) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/tidy.mjs", e) }
      }
      report.details = true
    }
  } catch (e) {
    log('归档细节提炼失败：' + (e?.message ?? e))
  }
  // 5.7 注入压缩正文重建（2026-12-07 定）：说话规矩 + 硬约束有改动时，自动重算压缩正文
  try {
    const { exe: nodeExe, env: nodeEnv } = resolveNode()
    const bic = path.join(base, 'build-inject-compact.mjs')
    if (fs.existsSync(nodeExe) && fs.existsSync(bic)) {
      execFileSync(nodeExe, [bic], { cwd: base, timeout: 120000, stdio: 'ignore', env: nodeEnv })
      report.compact = true
    }
  } catch (e) {
    log('注入压缩正文重建失败：' + (e?.message ?? e))
  }

  // 6.7 全量页编码压缩（2026-12-07 定）：3 天前的全量页压掉；memory-daily 已能读 .enc.zst
  try {
    const { exe: nodeExe, env: nodeEnv } = resolveNode()
    const enc = path.join(base, 'enc-compress.mjs')
    const pages = path.join(base, 'shared', '全量', '页')
    if (fs.existsSync(nodeExe) && fs.existsSync(enc) && fs.existsSync(pages)) {
      runEnc(nodeExe, [enc, '--dir', pages, '--min-age-days', '7'], nodeEnv, '全量页-7天以上')
      runEnc(nodeExe, [enc, '--dir', pages, '--readable', '--min-age-days', '1', '--max-age-days', '7'], nodeEnv, '全量页可读版-1到7天')
      report.encodedPages = true
    }
  } catch (e) {
    log('全量页压缩失败：' + (e?.message ?? e))
  }

  // 6.8 纯聊天页编码压缩（2026-12-07 定）：7 天前的聊天页压掉，chat-only 能读压缩归档再生
  try {
    const { exe: nodeExe, env: nodeEnv } = resolveNode()
    const enc = path.join(base, 'enc-compress.mjs')
    const chats = path.join(base, 'shared', '聊天')
    if (fs.existsSync(nodeExe) && fs.existsSync(enc) && fs.existsSync(chats)) {
      runEnc(nodeExe, [enc, '--dir', chats, '--min-age-days', '7'], nodeEnv, '聊天页-7天以上')
      report.encodedChats = true
    }
  } catch (e) {
    log('纯聊天页压缩失败：' + (e?.message ?? e))
  }

  // 6.9 压缩页对照表（2026-12-07 定）：不解压也能看每个 .enc.zst 里是什么
  try {
    const { exe: nodeExe, env: nodeEnv } = resolveNode()
    const encIdx = path.join(base, 'enc-index.mjs')
    if (fs.existsSync(nodeExe) && fs.existsSync(encIdx)) {
      execFileSync(nodeExe, [encIdx], { cwd: base, timeout: 300000, stdio: 'ignore', env: nodeEnv })
      report.encIndex = true
    }
  } catch (e) {
    log('压缩对照表失败：' + (e?.message ?? e))
  }
  // 8. 指针体检：根页、AGENTS 里反引号写着的路径挨个走一遍，走不通记一笔
  try {
    const { exe: nodeExe, env: nodeEnv } = resolveNode()
    const checker = path.join(base, 'path-check.mjs')
    if (fs.existsSync(nodeExe) && fs.existsSync(checker)) {
      const out = execFileSync(nodeExe, [checker], { cwd: base, timeout: 30000, encoding: 'utf8', env: nodeEnv })
      report.paths = true
      log('指针体检：' + String(out).trim().split('\n')[0])
    }
  } catch (e) {
    report.paths = false
    const detail = e?.stdout ? String(e.stdout).trim().replace(/\n/g, ' / ') : (e?.message ?? String(e))
    log('指针体检：' + detail)
  }

  // 7. 索引重建（只补缺，不会重复花钱）
  try {
    const r = await buildIndex({ log })
    report.reindexed = r.added
  } catch (e) {
    log('索引重建失败：' + (e?.message ?? e))
  }

  log(`修枝完成：翻叶截断 ${report.trimmed} 行，归档 ${report.archived} 份，索引新增 ${report.reindexed} 块`)
  return report
}

/** 每天该跑的时间点里最近的一个（今天 4:10 过了就是今天，没过就是昨天）。 */
export function latestTidyBoundary(hourLocal = 4, now = Date.now()) {
  const d = new Date(now)
  d.setHours(hourLocal, 10, 0, 0)
  if (d.getTime() > now) d.setDate(d.getDate() - 1)
  return d.getTime()
}

/** 下一个该跑的时间点。 */
export function nextTidyBoundary(hourLocal = 4, now = Date.now()) {
  const d = new Date(now)
  d.setHours(hourLocal, 10, 0, 0)
  if (d.getTime() <= now) d.setDate(d.getDate() + 1)
  return d.getTime()
}

/** 每天 4:10 跑一次；开机时发现错过就跑，和分页一个路子。 */
export function startDailyTidy({ hourLocal = 4, home = soulDir(), log = () => {}, onError = () => {} } = {}) {
  const stateFile = path.join(home, '.tidy-schedule.json')
  let timer = null
  let stopped = false
  let running = false

  const readLast = () => {
    try {
      return Number(JSON.parse(fs.readFileSync(stateFile, 'utf8')).lastRun) || 0
    } catch {
      return 0
    }
  }
  const writeLast = (ms) => {
    try {
      atomicWrite(stateFile, { lastRun: ms })
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/tidy.mjs", e) }
  }

  const run = async (why) => {
    if (running || stopped) return
    running = true
    try {
      await tidy({ log })
      writeLast(Date.now())
      log(`修枝完成（${why}）`)
    } catch (e) {
      onError(e)
    } finally {
      running = false
    }
  }

  const arm = () => {
    if (stopped) return
    const ms = Math.max(60_000, nextTidyBoundary(hourLocal) - Date.now())
    timer = setTimeout(async () => {
      await run('到点')
      arm()
    }, ms)
  }

  // 开机补跑：上一次该跑的点过了还没跑，说明那会儿不在
  const last = readLast()
  const boundary = latestTidyBoundary(hourLocal)
  if (last < boundary) {
    const gap = Math.max(1, Math.round((Date.now() - Math.max(last, boundary)) / 3600000))
    run(`补跑，距上次约 ${gap} 小时`)
  }
  arm()

  return { stop() { stopped = true; if (timer) clearTimeout(timer) } }
}
