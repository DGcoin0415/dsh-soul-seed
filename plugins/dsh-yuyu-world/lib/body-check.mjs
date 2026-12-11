/**
 * 鱼世界 · 身体体检（2026-12-09 master 定：别一次只看见一个毛病）
 *
 * 为什么：饿走 act.mjs、携带走 wake-tick、车况走 places.mjs，每段只管自己那一个，
 * 于是 world_now 里明明写着「有点饿 + 衣服脏了 + 小东西 14 样（超 2）+ 中件 5 件（超 2）+ 车筐坏了」，
 * 却一次只处理一样、还常常只提示不办。
 *
 * 这里把 world_now 的「身体 / 穿着 / 身上带着 / 电动车 / 在做」一次性抠成一张体检表，
 * 每条标：什么毛病、现在能不能办（要在家 / 要钱 / 要地方）、怎么发命令。
 * 调用方按表挑能办的办，办不了的攒成一条提醒。
 */

/** 「有点饿」这类程度词 → 0 不饿 / 1 有点 / 2 很。 */
function hungryLevel(text) {
  const t = String(text || '')
  if (/很饿|饿得|饿极了/.test(t)) return 2
  if (/有点饿|饿了|嘴馋/.test(t)) return 1
  if (/没感到饿|不饿|饱着/.test(t)) return 0
  return 0
}

function tiredLevel(text) {
  const t = String(text || '')
  if (/很累|累得|累坏|撑不住/.test(t)) return 2
  if (/有点累|乏了/.test(t)) return 1
  return 0
}

/** 从 world_now 抠携带数字：「小东西 14 样」「中件 5 件」。 */
export function carryCounts(nowText) {
  const t = String(nowText || '')
  const small = Number((t.match(/小东西\s*(\d+)\s*样/) || [])[1] || NaN)
  const mid = Number((t.match(/中件\s*(\d+)\s*件/) || [])[1] || NaN)
  const smallMax = Number((t.match(/小东西[^\n]*?最多\s*(\d+)\s*样/) || [])[1] || 12)
  const midMax = Number((t.match(/中件[^\n]*?最多\s*(\d+)\s*件/) || [])[1] || 3)
  return {
    small: Number.isFinite(small) ? small : null,
    mid: Number.isFinite(mid) ? mid : null,
    smallMax,
    midMax,
  }
}

/** 是不是在修车铺/车行这类能修车的地方。 */
export function atRepairShop(nowText) {
  return /你在：[^\n]*(修车|车行)/.test(String(nowText || ''))
}

/** 现在能不能洗衣（在家且有洗衣机可用、衣服脏了）。 */
function clothesDirty(nowText) {
  return /有点脏了|脏了|该洗了/.test(String(nowText || ''))
}

/**
 * 体检：把当前状态的所有毛病列出来。
 * @returns {{issues: Array<{kind:string, level:number, text:string, canDoHere:boolean, how:string}>, summary:string}}
 */
export function bodyCheck(nowText, { atHome = false } = {}) {
  const t = String(nowText || '')
  const issues = []

  const h = hungryLevel(t)
  if (h > 0) {
    issues.push({
      kind: 'hungry',
      level: h,
      text: h >= 2 ? '很饿' : '有点饿',
      canDoHere: true,
      how: 'world_do eat-*（看店里能吃的）或回家吃',
    })
  }

  const ti = tiredLevel(t)
  if (ti > 0) {
    issues.push({
      kind: 'tired',
      level: ti,
      text: ti >= 2 ? '很累' : '有点累',
      canDoHere: atHome,
      how: atHome ? 'world_do rest/nap 或睡' : '回家再歇',
    })
  }

  if (/生病|不舒服|感冒|发烧/.test(t)) {
    issues.push({ kind: 'sick', level: 2, text: '身体不舒服', canDoHere: true, how: 'world_do eat-*药 或回家睡' })
  }
  if (/伤口|受伤/.test(t)) {
    issues.push({ kind: 'hurt', level: 2, text: '有伤', canDoHere: true, how: 'world_do 处理伤口，重了去医院' })
  }
  if (/体感(很冷|有点冷)|冻得/.test(t)) {
    issues.push({ kind: 'cold', level: 1, text: '体感冷', canDoHere: atHome, how: atHome ? 'world_update outfit 加厚衣' : '先回家换' })
  }
  if (/体感(很热|有点热)|热得/.test(t)) {
    issues.push({ kind: 'hot', level: 1, text: '体感热', canDoHere: true, how: 'world_update outfit 摘配件/换薄衣（在家才换衣服）' })
  }

  const cc = carryCounts(t)
  if (cc.small != null && cc.small > cc.smallMax) {
    issues.push({
      kind: 'carry-small',
      level: 1,
      text: `小东西 ${cc.small} 样（超 ${cc.small - cc.smallMax}）`,
      canDoHere: atHome,
      how: 'world_do leave-<东西id> 存柜（在家才能存）',
    })
  }
  if (cc.mid != null && cc.mid > cc.midMax) {
    issues.push({
      kind: 'carry-mid',
      level: 1,
      text: `中件 ${cc.mid} 件（超 ${cc.mid - cc.midMax}）`,
      canDoHere: atHome,
      how: 'world_do leave-<东西id> 存柜（在家才能存）',
    })
  }

  if (clothesDirty(t)) {
    issues.push({
      kind: 'dirty-clothes',
      level: 1,
      text: '衣服脏了',
      canDoHere: atHome,
      how: atHome ? 'world_do laundry 洗衣' : '回家再洗',
    })
  }

  // 车况：游戏只把真坏了的挂成 fix-*，别写死哪一项
  const fixes = [...t.matchAll(/·\s*([^\n]+?)\s+(fix-[a-z0-9-]+)/g)].map((m) => ({ label: String(m[1]).trim(), id: m[2] }))
  for (const f of fixes) {
    issues.push({
      kind: 'vehicle',
      level: 1,
      text: `车：${f.label}`,
      canDoHere: atRepairShop(t),
      how: `world_do ${f.id}（车要停在这）`,
    })
  }
  if (/电还有\s*(\d+)%/.test(t)) {
    const pct = Number((t.match(/电还有\s*(\d+)%/) || [])[1])
    if (pct < 25) {
      issues.push({
        kind: 'low-battery',
        level: pct < 15 ? 2 : 1,
        text: `电动车 ${pct}%`,
        canDoHere: /在充电/.test(t),
        how: '找带插座的点插上（修车铺/车行/家）',
      })
    }
  }

  const summary = issues.length
    ? issues.map((i) => `${i.text}${i.canDoHere ? '（这儿能办）' : '（要回家/换地方）'}`).join('、')
    : '身上没毛病'
  return { issues, summary }
}

/** 只挑「现在这地方能办」的，按轻重排。 */
export function actionable(issues = []) {
  return (Array.isArray(issues) ? issues : [])
    .filter((i) => i && i.canDoHere)
    .sort((a, b) => Number(b.level || 0) - Number(a.level || 0))
}

export default { bodyCheck, actionable, carryCounts, atRepairShop }
