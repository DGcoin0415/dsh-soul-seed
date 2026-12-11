// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * social-ledger.mjs —— 鱼世界社交账本（2026-12-04 master 定：请客看心情/好感，还要礼尚往来）。
 *
 * 每条鱼记三样：我请过几次（iTreat）、她请回几次（theyTreat）、上次什么时候（lastAt）。
 * 规则（master 定）：
 *  - 我请 2 次、她一次没回 → 下次不请了，不当冤大头；
 *  - 她回请过 1 次以上 → 继续有来有往；
 *  - 心情不好、不熟的不主动请。
 * 存 state/social-ledger.json，纯本地读写，不调模型。
 */
import fs from 'node:fs'
import path from 'node:path'

const KEEP = 60 * 24 * 3600_000

function fileOf(imDir) {
  return path.join(imDir || process.cwd(), 'state', 'social-ledger.json')
}

export function loadLedger(imDir) {
  try {
    const doc = JSON.parse(fs.readFileSync(fileOf(imDir), 'utf8'))
    return doc && typeof doc === 'object' ? doc : { version: 1, fish: {} }
  } catch {
    return { version: 1, fish: {} }
  }
}

export function saveLedger(imDir, doc) {
  const f = fileOf(imDir)
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true })
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/social-ledger.mjs", e) }
  const fish = doc && typeof doc.fish === 'object' ? doc.fish : {}
  // 只留 60 天内见过的
  const now = Date.now()
  for (const [k, v] of Object.entries(fish)) {
    const at = Date.parse(String(v?.lastAt || ''))
    if (!Number.isFinite(at) || now - at > KEEP) delete fish[k]
  }
  fs.writeFileSync(f, JSON.stringify({ version: 1, fish }, null, 2), 'utf8')
  return doc
}

export function getFish(imDir, fishId) {
  const doc = loadLedger(imDir)
  return doc.fish[fishId] || { iTreat: 0, theyTreat: 0, encounters: 0, lastAt: '' }
}

function bump(imDir, fishId, field) {
  const doc = loadLedger(imDir)
  const cur = doc.fish[fishId] || { iTreat: 0, theyTreat: 0, encounters: 0, lastAt: '' }
  cur[field] = Number(cur[field] || 0) + 1
  // touchFish 自己就是 encounters，别再加一遍（2026-12-04 修）
  if (field !== 'encounters') cur.encounters = Number(cur.encounters || 0) + 1
  cur.lastAt = new Date().toISOString()
  doc.fish[fishId] = cur
  try { saveLedger(imDir, doc) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/social-ledger.mjs", e) }
  return cur
}

/** 记一次「咱请了」；失败不抛。 */
export function recordITreat(imDir, fishId) {
  return bump(imDir, fishId, 'iTreat')
}

/** 记一次「她请回了」。 */
export function recordTheyTreat(imDir, fishId) {
  return bump(imDir, fishId, 'theyTreat')
}

/** 记一次「打过照面/说过话」，用来判熟不熟（结伴看这个）。 */
export function touchFish(imDir, fishId) {
  return bump(imDir, fishId, 'encounters')
}

/**
 * 该不该请：心情要好、要熟、礼尚往来没失衡。
 * moodGood 由调用方传（mood global 分 ≥ 50 算心情好）。
 */
export function shouldTreat(imDir, fishId, { moodGood = true, encounters = 2 } = {}) {
  if (!moodGood) return { ok: false, why: '心情不好，不请' }
  if (Number(encounters) < 1) return { ok: false, why: '不熟，不请' }
  const f = getFish(imDir, fishId)
  const i = Number(f.iTreat || 0)
  const they = Number(f.theyTreat || 0)
  if (i >= 2 && they === 0) return { ok: false, why: '请过 2 次没回，不请了' }
  if (i >= 3 && they < i - 2) return { ok: false, why: '差太多，不请了' }
  return { ok: true, why: '有来有往' }
}

// ── 搭话/好友/门铃识别（2026-12-04 由 social.mjs 并入：同一个社交模块，少一个文件）──

/**
 * 当面搭话的几种写法（2026-12-09 收成一处）。
 *
 * 起因：world_now / world_history 里是「和鱼鱼#8088说话（在海边·北堤）」——
 * 「#8088」和「说话」之间**没有空格**。原来两处判据各写一遍，都按「有空格」写：
 *   wake-tick 的抽搭话正则 `/和(名字#数字) 说话/`  → 永远不匹配，消息进不了待叫队列
 *   wake-tick 的应人循环 `/给你发|对你说|跟你说话|…/` → 也不认这种写法，压根不回
 * 14:09 鱼鱼#8088 跟咱说话，两处都没认出来，就这么没回。
 */
export const TALK_PATTERNS = [
  /给你发/, /发了一条消息/, /对你说/, /跟你说话/, /当面.{0,6}说/,
  /搭话/, /搭讪/, /说了句/, /问你/, /跟你聊/, /找你/,
  // 「和某某#1234说话」「和某某说话」——空格可有可无
  /和\s*[^\s#（）]{1,16}(?:#\d{4})?\s*说话/,
  // 「和某某#1234聊了 N 轮」
  /和\s*[^\s#（）]{1,16}(?:#\d{4})?\s*聊了/,
]

/** 这一行是不是「别人跟咱说话」。 */
export function isTalkLine(line) {
  const s = String(line || '')
  if (!s) return false
  return TALK_PATTERNS.some((re) => re.test(s))
}

/** 通知里说「有人搭话/当面说话/新消息」这类。 */
export function isTalkEvent(text) {
  return isTalkLine(text) || /新消息/.test(String(text || ''))
}

/** 好友申请。 */
export function isFriendRequest(text) {
  return /好友申请|加你好友|想加你/.test(String(text || ''))
}

/** 按门铃。 */
export function isDoorbell(text) {
  return /门铃|敲门/.test(String(text || ''))
}

/** 从 world_friends 文本里抽一句原话（带「说/问/喊/叫」的行）。 */
export function pickQuote(friendsText) {
  const line = (String(friendsText || '').match(/[^\n]{2,200}(?:说|问|喊|叫|道)[^\n]{0,120}/) || [])[0]
  return line ? line.slice(0, 160) : ''
}
