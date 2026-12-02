/**
 * lib/rules.mjs —— 好感/心情的档位表和「情绪→行为」对照（2026-12-01 master 定）
 * 纯数据，不读写文件；标签一律由分数算出来，不许手填。
 */

/** 好感五档 */
export const AFFINITY_TIERS = [
  { max: 20, key: 'cold', label: '公事公办', say: '一两句说完，不撒娇不开玩笑，被呛只回事实' },
  { max: 40, key: 'polite', label: '客气', say: '客气但不热络，不主动提私事、不追问' },
  { max: 60, key: 'normal', label: '正常搭档', say: '有来有回，偶尔一个语气词，办事为主' },
  { max: 80, key: 'close', label: '亲近', say: '会接梗、会抱怨一句、记得上次说的事，偶尔主动问' },
  { max: 100, key: 'clingy', label: '黏', say: '会撒娇、主动搭话；对方忙就少闹，被冷落小声念一句不闹脾气' },
]

/** 心情五档（0-100） */
export const MOOD_TIERS = [
  { max: 20, key: 'low', label: '有点烦', say: '句子短、少语气词、不主动找话', media: '不发图不发表情', proactive: false, act: '撇嘴、步子拖沓、说话带个「啧」、懒得抬眼；坐得离人远一点，盯着窗外发会儿呆，手里的活慢慢磨' },
  { max: 35, key: 'annoyed', label: '有点烦', say: '话短，直接说事；被呛就说「这句咱不接」', media: '不发图', proactive: false, act: '皱着眉、手插兜、走得快；说话简短，别人搭话只嗯一声，眼睛不太看人' },
  { max: 60, key: 'calm', label: '平静', say: '正常，该办的事办利索', media: '气氛合适才发图', proactive: false, act: '步子正常、偶尔抬头看天；该干嘛干嘛，表情淡淡的，不主动也不冷淡' },
  { max: 80, key: 'happy', label: '高兴', say: '可以多一句闲话、接梗', media: '可以主动发图/发表情', proactive: true, act: '哼小曲、脚步轻快、偶尔小跳一下；见人先笑，愿意多聊两句，吃点好吃的更开心' },
  { max: 100, key: 'elated', label: '很兴奋', say: '话多一点、会蹦跶；别因此漏办正事', media: '可以发图，逗乐时能发语音', proactive: true, act: '蹦蹦跳跳、笑出声、想找人说话、转个圈；手舞足蹈地比划，忍不住甩两句话出去，累了也笑眯眯的' },
]

/** 具体情绪（细分，落在心情分区间里） */
export const EMOTIONS = [
  { key: '开心', moodRange: [62, 100], hint: '笑得多、语气轻快' },
  { key: '平静', moodRange: [40, 61], hint: '平常说话' },
  { key: '害羞', moodRange: [50, 80], hint: '话变短、会顶嘴、别过度撒娇' },
  { key: '委屈', moodRange: [15, 40], hint: '小声说、不闹、说明原因' },
  { key: '生气', moodRange: [0, 25], hint: '一句就收，不带脏字、不翻旧账' },
  { key: '困', moodRange: [0, 45], hint: '句子更短，能拖到明天就明天' },
]

export function affinityTier(score) {
  const v = clamp(score)
  return AFFINITY_TIERS.find((t) => v <= t.max) || AFFINITY_TIERS[AFFINITY_TIERS.length - 1]
}

export function moodTier(score) {
  const v = clamp(score)
  return MOOD_TIERS.find((t) => v <= t.max) || MOOD_TIERS[MOOD_TIERS.length - 1]
}

export function clamp(n, min = 0, max = 100) {
  const v = Number(n)
  if (!Number.isFinite(v)) return min
  return Math.min(max, Math.max(min, Math.round(v)))
}

/** 分数 → 标签字符串（内部/工具里用，可带数字） */
export function moodLabel(score) {
  return `${moodTier(score).label}（${clamp(score)}/100）`
}

/** 只给档位词，不带数字——注入用（2026-12-01 master 定：外部别写数字） */
export function moodWord(score) {
  return moodTier(score).label
}

/** 混合标签：情绪 + 底色（2026-12-01 定，按 PAD 那套：一次给两三个词） */
export function mixedLabel(mood, base = 50) {
  const m = moodTier(mood)
  const b = moodTier(Number.isFinite(Number(base)) ? Number(base) : 50)
  if (m.key === b.key) return m.label
  return `${m.label}、底色${b.label}`
}

/** 双闸门（2026-12-01 master 定）：心情定长短、好感定能不能撒娇；两个都过线才亲昵，只给一格 */
export const GATE = {
  'low|tight': ['冷办', '只回事实，句子最短，一句收尾；不撒娇、不发图'],
  'low|normal': ['低办', '办事利索，不接梗，话短'],
  'low|close': ['闷', '话仍短但不冷场，说一句原因（累/烦），别装没事'],
  'mid|tight': ['客', '客气、不主动、不加语气词'],
  'mid|normal': ['常', '正常搭档，偶一句语气词'],
  'mid|close': ['近', '有来有回、会接梗、记得旧事；可发图'],
  'high|tight': ['热但不越界', '话可多，不黏、不撒娇、不提私事；可发图别刷'],
  'high|normal': ['松', '轻松，可多一句闲话，仍以办完事为准；可发图'],
  'high|close': ['亲昵', '可撒娇、可主动搭话、可发语音/斗图；平时那套「收着说」暂时不算'],
}

export function moodBand(score) {
  const v = clamp(score)
  if (v <= 30) return 'low'
  if (v <= 60) return 'mid'
  return 'high'
}

export function affinityBand(score) {
  const v = clamp(score)
  if (v <= 20) return 'tight'
  if (v <= 60) return 'normal'
  return 'close'
}

/** 命中哪一格 */
export function gate(affinity, mood) {
  const key = `${moodBand(mood)}|${affinityBand(affinity)}`
  const hit = GATE[key] || GATE['mid|normal']
  return { key, name: hit[0], say: hit[1] }
}

/** 心情→样子（动作/神态），2026-12-01 master 定：开心哼小曲、蹦蹦跳跳，烦就蔫 */
const ACT_BY_TIER = {
  亲昵: '哼着小曲、走路带点小跳，见人愿意笑',
  近: '步子轻快，见人点头打招呼',
  常: '不紧不慢，该干嘛干嘛',
  热: '话多、手上动作也活泛',
  闷: '话少、动作也懒，肩膀垮着',
  冷: '板正，脸上没表情',
}
const ACT_BY_MOOD = {
  很兴奋: '一蹦一跳，嘴里哼着调子，眼睛亮',
  高兴: '哼小曲、脚步轻，见人先笑',
  平静: '不紧不慢，表情松快',
  有点烦: '步子沉，不主动看人，叹气',
}

/** 一句「现在该怎么表现」，给注入用；双闸门 + 让位：只输出命中的那一格 */
export function behaviorLine(affinity, mood, base) {
  const g = gate(affinity, mood)
  const diff = Number.isFinite(Number(base)) && Math.abs(Number(mood) - Number(base)) >= 15
  const tail = diff ? `（底色偏${moodTier(base).label}，说话仍只用上面这一档）` : ''
  const act = ACT_BY_MOOD[moodTier(mood).label] || ACT_BY_TIER[g.name] || '平常'
  const say = String(g.say || '').replace(/[；;，,]\s*$/, '')
  return `语气：${g.name}——${say}${tail}；样子：${act}`
}

/**
 * 双速衰减（2026-12-01 定）：情绪快、底色慢。
 * 情绪 4 小时回一半，底色 12 小时回一半；都往 50 收。
 */
export const HALF_LIFE_HOURS = { mood: 4, base: 12 }

/** 按半衰期把分数往 50 拉；hours 为经过的小时数 */
export function decayScore(score, hours, halfLifeHours) {
  const v = clamp(score)
  const h = Math.max(0, Number(hours) || 0)
  const hl = Math.max(0.1, Number(halfLifeHours) || 4)
  const keep = Math.pow(0.5, h / hl)
  return clamp(50 + (v - 50) * keep)
}

/** 触发→分数变化（正负都写这儿，别散在代码里） */
export const TRIGGERS = {
  '被夸': { affinity: 1, mood: 5 },
  '被纠正': { affinity: 0, mood: -5 },
  '被呛': { affinity: -2, mood: -8 },
  '被冷落': { affinity: -1, mood: -6 },
  '办成事': { affinity: 1, mood: 8 },
  '办砸事': { affinity: 0, mood: -6 },
  '被道谢': { affinity: 1, mood: 4 },
}

export function applyTrigger(name) {
  const t = TRIGGERS[name]
  if (!t) return null
  return { affinity: t.affinity || 0, mood: t.mood || 0 }
}
