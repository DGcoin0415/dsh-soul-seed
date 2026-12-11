/**
 * lib/store.mjs —— 读写 people.json（接管 dsh-misa-soul 那本账，格式不动）
 * 原子写：先写 .tmp 再 rename；读失败返回空壳，不抛。
 */
import fs from 'node:fs'
import path from 'node:path'
import { clamp, affinityTier, moodTier, decayScore, HALF_LIFE_HOURS } from './rules.mjs'

export function defaultPeopleFile() {
  const home = process.env.USERPROFILE || process.env.HOME || ''
  return process.env.DSH_PEOPLE_FILE || path.join(home, '.dsh', 'im', 'shared', 'people', 'people.json')
}

export function loadPeople(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!j.global) j.global = { affinity: 55, mood: 50 }
    if (!j.people) j.people = {}
    return j
  } catch {
    return { version: 1, global: { affinity: 55, mood: 50 }, people: {} }
  }
}

export function savePeople(file, data) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  fs.renameSync(tmp, file)
  return true
}

/** 拿到某个人的记录（没有就建一个） */
export function personRecord(data, key, name) {
  if (!data.people[key]) {
    data.people[key] = {
      name: name || key,
      affinity: data.global?.affinity ?? 55,
      mood: 50,
      base: 50, // 慢层底色（2026-12-01 定：情绪快、底色慢）
      baseAt: new Date().toISOString(),
      firstSeen: new Date().toISOString(),
      lastSeen: new Date().toISOString(),
      encounters: 0,
      notes: [],
    }
  }
  if (name) data.people[key].name = name
  return data.people[key]
}

/** 改分：delta 可正可负，返回 {affinity, mood, label, why} */
export function changeScore(data, key, { affinity = 0, mood = 0, why = '' } = {}) {
  const rec = personRecord(data, key)
  const beforeA = rec.affinity ?? 55
  const beforeM = rec.mood ?? 50
  const beforeB = rec.base ?? 50
  rec.affinity = clamp(beforeA + Number(affinity || 0))
  rec.mood = clamp(beforeM + Number(mood || 0))
  // 慢层只吸收三成情绪变化：一次挨骂不会把底色砸穿（2026-12-01 定）
  if (Number(mood || 0) !== 0) rec.base = clamp(beforeB + Number(mood || 0) * 0.3)
  rec.lastSeen = new Date().toISOString()
  rec.moodWhy = why || rec.moodWhy || ''
  rec.moodAt = new Date().toISOString()
  return {
    key,
    affinity: rec.affinity,
    mood: rec.mood,
    base: rec.base,
    affinityLabel: affinityTier(rec.affinity).label,
    moodLabel: moodTier(rec.mood).label,
    before: { affinity: beforeA, mood: beforeM, base: beforeB },
    why,
  }
}

/** 双速回落（2026-12-01 定）：情绪 4 小时回一半、底色 12 小时回一半，都往 50 收 */
export function decayByTime(data, hours = 1) {
  const moved = []
  const apply = (rec) => {
    const bm = rec.mood ?? 50
    const bb = rec.base ?? 50
    rec.mood = decayScore(bm, hours, HALF_LIFE_HOURS.mood)
    rec.base = decayScore(bb, hours, HALF_LIFE_HOURS.base)
    if (rec.mood !== bm || rec.base !== bb) {
      moved.push({ from: bm, to: rec.mood, baseFrom: bb, baseTo: rec.base })
    }
  }
  if (data.global) apply(data.global)
  for (const rec of Object.values(data.people || {})) apply(rec)
  return moved
}

/** 每日回落：心情向 50 靠，好感不动 */
export function decayAll(data, rate = 0.25) {
  const moved = []
  const pull = (v) => {
    const n = Number(v)
    if (!Number.isFinite(n)) return 50
    const next = n + (50 - n) * rate
    return Math.round(next)
  }
  if (data.global) {
    const b = data.global.mood
    data.global.mood = pull(b)
    if (data.global.mood !== b) moved.push({ key: 'global', from: b, to: data.global.mood })
  }
  for (const [k, rec] of Object.entries(data.people || {})) {
    const b = rec.mood
    rec.mood = pull(b)
    if (rec.mood !== b) moved.push({ key: k, from: b, to: rec.mood })
  }
  return moved
}
