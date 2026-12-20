// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * 鱼世界 · 注入闸（2026-12-09 master 定）
 *
 * 目标：鱼世界会话「只注入鱼世界相关功能 + 基本注入；因果类算基本，鱼世界用得上的都算基本」。
 * 做法：其他插件挂在 systemPrompt 上的 section，只要在拒绝名单里，到这个会话就摘掉。
 * （正面清单那部分由 yuyu-world 的规则段 + lib/basic-inject.mjs 提供。）
 *
 * 拒绝名单：内置几条 + 可在 shared/.yuyu-inject-deny.json 追加：
 *   { "deny": ["名字或前缀*", ...] }        —— 追加到内置
 *   { "allow": ["名字", ...] }              —— 从内置里放行（比如 master 以后想让鱼世界也能出图）
 *
 * 只摘「跟鱼世界无关」的：出图说明、生图意图、斗图规则这类；工具本身照常注册，不删工具。
 * 被摘的段名会记到 ~/.dsh/yuyu/inject-dropped.log，排查「这轮为什么没注入 X」用。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const YUYU_DIR = path.join(os.homedir(), '.dsh', 'yuyu')
const IM_DIR = path.join(os.homedir(), '.dsh', 'im')

/** 内置拒绝名单（前缀以 * 结尾表示按前缀匹配）。 */
export const BUILTIN_DENY = [
  'image-studio:guide', // 生图说明 + 参考库目录：鱼世界不画图
  'qwen-paint:*', // 出图内联展示 / 生图意图判定
  'dsh-expression:companion', // 斗图规则：鱼世界不是群聊
]

function readConfig() {
  try {
    const raw = fs.readFileSync(path.join(IM_DIR, 'shared', '.yuyu-inject-deny.json'), 'utf8').replace(/^\uFEFF/, '')
    const j = JSON.parse(raw)
    return {
      deny: Array.isArray(j?.deny) ? j.deny.map(String).filter(Boolean) : [],
      allow: Array.isArray(j?.allow) ? j.allow.map(String).filter(Boolean) : [],
    }
  } catch {
    return { deny: [], allow: [] }
  }
}

function matches(rule, name) {
  const r = String(rule || '').trim()
  if (!r) return false
  if (r.endsWith('*')) return name.startsWith(r.slice(0, -1))
  return name === r
}

/** 这个 section 名该不该在鱼世界会话里被摘掉。 */
export function shouldDrop(name, cfg = readConfig()) {
  const n = String(name || '').trim()
  if (!n) return false
  if (cfg.allow.some((x) => matches(x, n))) return false
  return [...BUILTIN_DENY, ...cfg.deny].some((x) => matches(x, n))
}

// 2026-12-17 修：这是「按设计摘掉出图说明」，不是故障；但每轮 assemble 都写一行，
// 一天能刷上万行（12-17 已 11786 行），反而让人以为注入出了毛病。
// 同一组段名 10 分钟内只记一条，期间的重复合并成次数。
let lastDropKey = ''
let lastDropAt = 0
let dropRepeat = 0

function logDropped(names) {
  if (!names.length) return
  // 自测跑的时候别往正式日志里灌（selftest 里设 DSH_YUYU_GATE_LOG=0）
  if (String(process.env.DSH_YUYU_GATE_LOG ?? '') === '0') return
  try {
    const key = names.slice().sort().join('|')
    const now = Date.now()
    if (key === lastDropKey && now - lastDropAt < 10 * 60 * 1000) {
      dropRepeat += 1
      return
    }
    const repeatNote = dropRepeat > 0 ? `（期间重复 ${dropRepeat} 轮，已合并）` : ''
    lastDropKey = key
    lastDropAt = now
    dropRepeat = 0
    fs.mkdirSync(YUYU_DIR, { recursive: true })
    const stamp = new Date().toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' })
    fs.appendFileSync(
      path.join(YUYU_DIR, 'inject-dropped.log'),
      `- ${stamp} 摘掉 ${names.length} 段：${names.join('、')}${repeatNote}\n`,
      'utf8',
    )
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/inject-gate.mjs", e) }
}

/**
 * 挂注入闸。只在鱼世界会话生效，其它会话原样返回。
 * ctx.on 的签名照 dsh-meme：(_assembly, context, next) → assembled。
 */
export function installInjectGate(ctx, { isYuyuSession }) {
  try {
    ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
      const assembled = await next()
      try {
        const session = context?.agent?.session
        if (!isYuyuSession(session)) return assembled
        if (!assembled || typeof assembled !== 'object') return assembled
        const cfg = readConfig()
        const dropped = []
        const pick = (list) => {
          if (!Array.isArray(list)) return list
          const kept = []
          for (const s of list) {
            const n = typeof s?.name === 'string' ? s.name : ''
            if (n && shouldDrop(n, cfg)) dropped.push(n)
            else kept.push(s)
          }
          return kept
        }
        // 段（section，进提示词）和动态上下文（context，进历史快照）都过一遍——
        // 生图说明走的是 systemPrompt.context，光摘 sections 拦不住。
        const sections = pick(assembled.sections)
        const contexts = pick(assembled.contexts)
        if (!dropped.length) return assembled
        logDropped(dropped)
        return { ...assembled, sections, contexts }
      } catch {
        return assembled
      }
    })
  } catch {
    // 宿主没有这个钩子就安静跳过，不影响任何会话
  }
}
