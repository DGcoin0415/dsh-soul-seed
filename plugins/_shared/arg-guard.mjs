/**
 * 插件共用 · 参数闸（2026-12-04 master 定）
 *
 * 规矩：**涉及命令/参数的东西，先看源再发**——游戏的看 world_now / world_guide，
 * 插件的看接口返回、本地清单、说明书。凭记忆拼 id/字段，一律不发。
 * 这条不只鱼世界用，所有会往外发命令或改数据的插件都该用。
 *
 * 用法：
 *   import { requireFields, mustBeListed } from '../_shared/arg-guard.mjs'
 *   requireFields('world_say', args, [['fish', '对谁说']])
 *   mustBeListed(args.id, lastNowText, { label: 'world_now' })   // 不在这份文本里就不发
 */

/** 通用动词：不需要出现在清单里 */
const GENERIC = /^(work|sleep|wake|wash|bath|laundry|drill|stall|bin|sit|read|newspaper|clean)$/

export class ArgGuardError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ArgGuardError'
  }
}

/**
 * 必填字段：缺一个就抛，不发请求。
 * @param {string} tool 工具名（只用于报错文案）
 * @param {object} args 参数
 * @param {Array<[string,string]>} spec [[字段, 中文说明], ...]
 */
export function requireFields(tool, args, spec = []) {
  for (const [key, label] of spec) {
    const v = args ? args[key] : undefined
    if (v == null || String(v).trim() === '') {
      throw new ArgGuardError(`${tool} 没带 ${label || key}：先补上再发；不知道填什么就别发`)
    }
  }
  return true
}

/**
 * 具体编号必须在「最新一份源」里出现过，否则不发。
 * @param {string} id          要发的 id（order-2172、eat-gut-med…）
 * @param {string} sourceText  最新一份源（world_now 文本、接口清单、目录列表…）
 * @param {object} opts        { label: 源的名字, where: 去哪看 }
 */
export function mustBeListed(id, sourceText, opts = {}) {
  const v = String(id || '')
  if (!v) throw new ArgGuardError('没带 id：先看清单再发')
  if (GENERIC.test(v)) return true
  const text = String(sourceText || '')
  if (!text) throw new ArgGuardError(`先拉一眼${opts.label || '清单'}（${opts.where || '确认 id'}）再发，别凭记忆拼`)
  if (!text.includes(v)) {
    throw new ArgGuardError(
      `「${v}」不在最新${opts.label || '清单'}里：先看一眼${opts.where || '源'}确认 id 再发，别凭记忆拼`,
    )
  }
  return true
}
