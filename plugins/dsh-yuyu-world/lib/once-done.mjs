/**
 * 鱼世界 · 「在家一天一遍」的完成账（2026-12-13 master 定）
 *
 * 老做法：闸直接读 world_now 的「今天到现在：做过 … 洗碗」。
 * 但世界那句「做过」是动作一开头就记的——动作被别的命令顶掉、没真做完，也照样记上。
 * 结果：中断一次，当天再发就被「今天已经洗过」硬拦，这锅只能等明天。
 *
 * 新做法：只认「真做完」。world_do 回执里出现完成词（洗好了/做好了/结束了…）才记账，
 * 而且排除「没做完就停了」这类中断回执。没做完 → 不记账 → 当天还能补。
 */
import path from 'node:path'
import { bjDateKey, readJson, atomicWriteJson } from './time.mjs'

/** 一天只做一遍的家务：id → 中文说法（和 index.js 的闸共用一份）。 */
export const ONCE_A_DAY = {
  'bath': '洗个热水澡',
  'wash-up': '洗脸刷牙',
  'tidy': '整理东西',
  'clean': '打扫',
  'laundry': '洗衣服',
  'dishes': '洗碗',
  'trim-nails': '剪指甲',
  'stretch': '伸展一下身体',
}

function storeFile() {
  return path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh', 'yuyu', 'state', 'once-done.json')
}

function load(now) {
  const day = bjDateKey(now)
  const raw = readJson(storeFile(), {})
  const ids = raw && raw.day === day && raw.ids && typeof raw.ids === 'object' ? raw.ids : {}
  return { day, ids }
}

/** 记一件「今天真做完了」。 */
export function markOnceDone(id, now = Date.now()) {
  const key = String(id || '')
  if (!ONCE_A_DAY[key]) return false
  const { day, ids } = load(now)
  ids[key] = now
  atomicWriteJson(storeFile(), { day, ids })
  return true
}

/** 今天这件是不是真做完了（跨天自动算没做）。 */
export function isOnceDone(id, now = Date.now()) {
  const key = String(id || '')
  if (!ONCE_A_DAY[key]) return false
  const { ids } = load(now)
  return Boolean(ids[key])
}

// 中断回执先排除：「洗碗没做完就停了」「吃白米饭没吃完就走」都不算完成。
const NOT_DONE = /没做完|没吃完|没洗完|没做好|没收拾完|没整理完|被打断|中断/
// 完成回执（世界给的说法）：洗好了 / 做好了 / 吃白米饭结束了 / 打扫干净 …
const DONE = /洗好了|洗好|洗完|做好了|做熟|出锅|整理好|收拾好|打扫干净|剪好|拉伸完|睡了一觉|睡醒|吃完了|结束了/

/** 回执文本是不是「真做完了」。 */
export function isFinishReceipt(text) {
  const t = String(text || '')
  if (!t) return false
  if (NOT_DONE.test(t)) return false
  return DONE.test(t)
}

/** world_do 回执进来时调：真做完了就把这件记进当天完成账。 */
export function recordOnceFromReceipt(id, text, now = Date.now()) {
  const key = String(id || '')
  if (!ONCE_A_DAY[key]) return false
  if (!isFinishReceipt(text)) return false
  return markOnceDone(key, now)
}
