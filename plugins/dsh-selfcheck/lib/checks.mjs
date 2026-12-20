// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

// 四类检查的定义 + 逐类跑子进程。
//
// 只调用 im 下已有的四个脚本，不复制、不修改它们。
// 子进程 stdio 直接指向 run-<target>.log 的文件描述符（不用 pipe 捕获，避开沙箱 EPERM），
// 跑完从同一个文件里读尾部几行当结论依据。
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { IM_DIR } from './config.mjs'

export { IM_DIR }

/** 单类超时 10 分钟。 */
export const RUN_TIMEOUT = 10 * 60 * 1000

export const CHECKS = [
  {
    target: 'backup',
    script: 'backup-check.mjs',
    desc: '备份体检',
    note: '近 7 天改过的关键文件有没有 .bak 或 ~/.dsh/backups 备份',
  },
  {
    target: 'automation',
    script: 'automation-check.mjs',
    desc: '全自动体检',
    note: '按底表 shared/资料/全自动清单.md 逐项查有没有做/接上',
  },
  {
    target: 'pending',
    script: 'pending-check.mjs',
    desc: '挂账体检',
    note: '任务/手头没完/过期承诺：答应自动做的有没有没做完',
  },
  {
    target: 'health',
    script: 'health-check.mjs',
    desc: '生效性体检',
    note: '因果覆盖/自进化/文件新鲜度/核心自测',
  },
  {
    target: 'wiring',
    script: 'wiring-check.mjs',
    desc: '接线体检',
    note: '死模块（lib 里没人引用的 mjs）+ 动作闸认真实入口 tool 名',
  },
  {
    target: 'crop',
    script: 'crop-check.mjs',
    desc: '裁剪健康',
    note: '空转率 / system-prune 频率',
  },

  {
    target: 'plugins',
    script: 'scan-plugins.mjs',
    desc: '插件巡检',
    note: '注册清单/入口语法/日志报错/今日裁剪',
  },
  {
    target: 'scan',
    script: 'scan-self.mjs',
    desc: '家底实况',
    note: '扫家底；会写根页的自动区',
  },
  {
    target: 'tree',
    script: 'tree-check.mjs',
    desc: '记忆树体检',
    note: 'JSON 解析、坏引用、空/超大文件',
  },
  {
    target: 'bom',
    script: 'bom-check.mjs',
    desc: 'BOM 体检',
    note: 'fix=true 时走 --fix',
  },
  {
    target: 'path',
    script: 'path-check.mjs',
    desc: '路径体检',
    note: '根页/AGENTS 里的反引号路径逐个走一遍',
  },
  // 2026-12-17 新增四类：原来只查「自己的 65 项」，系统级健康（分身活跃/插件齐/仪表有数/注入没刷屏）没人查
  {
    target: 'wake',
    script: 'wake-check.mjs',
    desc: '分身活跃',
    note: 'wake.json 10 分钟内更新、wake.log 30 分钟内、plugin-load 有内容',
  },
  {
    target: 'plugin',
    script: 'plugin-check.mjs',
    desc: '插件清单对账',
    note: '模板 ↔ package.json ↔ 本体侧 plugin-load.json 三处一致',
  },
  {
    target: 'cost',
    script: 'cost-check.mjs',
    desc: '花费/上下文读数',
    note: 'avgCny 是数字；pct 为空时区分「没开」与「真读不到」',
  },
  {
    target: 'inject',
    script: 'inject-check.mjs',
    desc: '注入闸',
    note: '今天被摘行数（>200 算刷屏）、摘过哪些段、自定义名单规模',
  },
]

export function checkByTarget(target) {
  return CHECKS.find((c) => c.target === target) || null
}

/** 去掉终端颜色控制符，报告里干净点。 */
function stripAnsi(s) {
  return s.replace(/\u001b\[[0-9;]*m/g, '')
}

/** 读日志尾部 n 行非空行。 */
export function tailLines(file, n = 8) {
  try {
    const txt = stripAnsi(fs.readFileSync(file, 'utf8'))
    return txt
      .split(/\r?\n/)
      .map((l) => l.replace(/\s+$/, ''))
      .filter((l) => l.trim() !== '')
      .slice(-n)
  } catch {
    return []
  }
}

const fmtMs = (ms) => (ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`)

/**
 * 跑一类。返回：
 * { target, ok, status: 'pass'|'fail'|'timeout'|'error'|'missing', code, ms, logFile, tail, error? }
 */
export function runOne(check, { dir, fix = false } = {}) {
  const started = Date.now()
  const script = path.join(IM_DIR, check.script)
  const logFile = path.join(dir, `run-${check.target}.log`)

  return new Promise((resolve) => {
    const mk = (status, extra = {}) => {
      const ms = Date.now() - started
      return {
        target: check.target,
        desc: check.desc,
        ok: status === 'pass',
        status,
        code: extra.code ?? null,
        signal: extra.signal ?? null,
        ms,
        logFile,
        tail: tailLines(logFile, 8),
        ...extra,
      }
    }

    if (!fs.existsSync(script)) {
      const msg = `[dsh-selfcheck] 找不到脚本：${script}\n`
      try { fs.writeFileSync(logFile, msg, 'utf8') } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/checks.mjs", e) }
      resolve(mk('missing', { error: `找不到脚本 ${check.script}` }))
      return
    }

    let fd = null
    try {
      fs.mkdirSync(dir, { recursive: true })
      fd = fs.openSync(logFile, 'w')
    } catch (err) {
      resolve(mk('error', { error: `建运行日志失败：${err.message}` }))
      return
    }

    const args = check.target === 'bom' && fix ? [script, '--fix'] : [script]
    let child
    try {
      child = spawn(process.execPath, args, {
        cwd: IM_DIR,
        stdio: ['ignore', fd, fd], // 不用 pipe：输出直接进日志文件描述符
        windowsHide: true,
      })
    } catch (err) {
      try { fs.closeSync(fd) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/checks.mjs", e) }
      resolve(mk('error', { error: `启动子进程失败：${err.message}` }))
      return
    }

    let settled = false
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try { child.kill() } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/checks.mjs", e) }
    }, RUN_TIMEOUT)
    if (typeof timer.unref === 'function') timer.unref()

    const closeFd = () => { try { if (fd !== null) fs.closeSync(fd) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/checks.mjs", e) } fd = null }

    const finish = (extra) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      closeFd()
      const base = mk(timedOut ? 'timeout' : extra.status, extra)
      if (timedOut) base.error = `超过 ${fmtMs(RUN_TIMEOUT)} 没跑完，已终止`
      resolve(base)
    }

    child.on('error', (err) => finish({ status: 'error', error: `子进程错误：${err.message}` }))
    child.on('close', (code, signal) => {
      const pass = !timedOut && code === 0 && !signal
      finish({ status: pass ? 'pass' : 'fail', code, signal })
    })
  })
}

/** 按顺序跑若干类；onResult 每跑完一类回调一次（定时任务用）。 */
export async function runTargets(targets, { dir, fix = false, onResult } = {}) {
  const out = []
  for (const target of targets) {
    const check = checkByTarget(target)
    if (!check) continue
    const result = await runOne(check, { dir, fix: check.target === 'bom' && fix })
    out.push(result)
    try { onResult?.(result) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/checks.mjs", e) }
  }
  return out
}
