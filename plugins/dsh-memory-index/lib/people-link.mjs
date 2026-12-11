/**
 * people-link.mjs —— 把「人」接成节点（2026-12-08）
 *
 * 为什么要有这个：因果边的 who 字段是**文本**（「master」「米萨」「老王」），
 * people.json 里的人是**账号**（qq:master、wx:xxx）。两边认不出是同一个人，
 * 所以「这个人相关的事/物/时」三路取交集永远为空——实测 whoId 是 0 条。
 *
 * 做法：
 *   ① 读 people.json 建一张「叫法 → 账号」表（nickname / name / 别名 / 备注里的自称）
 *   ② 边里的 who 文本拿去匹配这张表，命中的写 whoId
 *   ③ 匹配不上但看着像人的（2-4 个汉字、不是虚词），单独记成「未登记的人」，等人确认
 *
 * 纯本地、纯规则、0 token。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HOME = os.homedir()
const PEOPLE_FILE = process.env.DSH_PEOPLE_FILE || path.join(HOME, '.dsh', 'im', 'shared', 'people', 'people.json')
const INDEX_DIR = process.env.DSH_MEMORY_INDEX || path.join(HOME, '.dsh', 'memory-index')
const CAUSAL_FILE = process.env.DSH_MEMORY_INDEX_CAUSAL || path.join(INDEX_DIR, 'causal.jsonl')

/** 明显不是人的词（避免把「这个」「然后」当人） */
const NOT_PERSON = new Set(
  ('我们 他们 你们 这个 那个 然后 所以 但是 因为 如果 就是 可以 需要 应该 已经 还是 不是 这样 那样 什么 怎么 为什么 现在 刚才 ' +
    '系统 插件 任务 消息 通知 结果 测试 大家 有人 谁 全部 部分 东西 事情 时间 地方 上面 下面 里面 外面 前面 后面 一起 一个 两个 ' +
    '会话 子代理 主会话 后台 日志 文件 目录 路径 配置 规则 说法 问题 原因 后果 做法 办法 时机 时候 脸 手 脚 头 眼 身体')
    .split(/\s+/)
    .filter(Boolean),
)

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

function readJsonl(file) {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l)
        } catch {
          return null
        }
      })
      .filter(Boolean)
  } catch {
    return []
  }
}

/** 建「叫法 → 账号」表。返回 Map<叫法, {key, name}>
 *
 *  2026-12-08 踩过：people.json 里有空壳记录（qq:master / qq:DGcoin 只有 key，
 *  encounters=0、notes 空），真正有数据的是 masterKeys 里那个长 id。
 *  别名表要是先认了空壳，查这个人的账本就是一片空。
 *  规则：**优先指向有数据的账号**（encounters>0 或 notes 非空），空壳只当兜底。
 */
export function buildAliasIndex() {
  const p = readJson(PEOPLE_FILE, {})
  const idx = new Map()
  const put = (alias, key, name, weight = 0) => {
    const a = String(alias || '').trim()
    if (!a || a.length < 2 || a.length > 12) return
    if (NOT_PERSON.has(a)) return
    const prev = idx.get(a)
    // 已有条目但这条更「实」，就覆盖
    if (!prev || weight > prev.weight) idx.set(a, { key, name, weight })
  }
  // 有数据的账号先上（权重高）
  for (const [key, person] of Object.entries(p.people || {})) {
    if (!person) continue
    const name = String(person.name || '').trim()
    const activity = Number(person.encounters || 0) + (person.notes || []).length * 2
    const weight = activity > 0 ? 10 + activity : 0
    put(name, key, name, weight)
    for (const a of person.aliases || []) put(a, key, name, weight)
    for (const n of person.notes || []) {
      const m = String(n.summary || '').match(/(?:我叫|叫我|名字是)([\u4e00-\u9fa5]{2,8})/)
      if (m) put(m[1], key, name, weight)
    }
  }
  // 固定叫法：优先指向「有数据」的那个账号
  const masterKey = (p.masterKeys || [])[0] || 'qq:master'
  put('master', masterKey, 'DGcoin', 99)
  put('任康', masterKey, 'DGcoin', 99)
  put('DGcoin', masterKey, 'DGcoin', 99)
  put('米萨', 'self', '米萨', 99)
  return idx
}

/**
 * 把一段文本里出现的人名解析成账号。
 * @returns {Array<{alias, key, name}>} 长名优先（「任康」比「康」准）
 */
export function peopleInText(text, aliasIndex) {
  const idx = aliasIndex || buildAliasIndex()
  const t = String(text || '')
  if (!t) return []
  const aliases = [...idx.keys()].sort((a, b) => b.length - a.length)
  const hit = []
  const taken = []
  for (const a of aliases) {
    if (!t.includes(a)) continue
    // 已被更长的人名占用的位置不重复认（「任康」占住后「康」不再算）
    let pos = t.indexOf(a)
    let clash = false
    while (pos >= 0) {
      if (taken.some(([s, e]) => pos < e && pos + a.length > s)) {
        clash = true
        break
      }
      pos = t.indexOf(a, pos + 1)
    }
    if (clash) continue
    const p = idx.get(a)
    hit.push({ alias: a, key: p.key, name: p.name })
    taken.push([t.indexOf(a), t.indexOf(a) + a.length])
  }
  return hit
}

/**
 * 给因果边补 whoId：who 文本 → 人的账号。
 * 只改内存对象，不写盘（调用方决定怎么写）。
 */
export function attachWhoIds(edges, aliasIndex) {
  const idx = aliasIndex || buildAliasIndex()
  let filled = 0
  let unresolved = 0
  const unknown = new Map()
  for (const e of edges) {
    if (!e) continue
    const txt = [e.who, e.cause, e.effect].filter(Boolean).join(' ')
    const people = peopleInText(txt, idx)
    if (people.length) {
      e.whoId = people[0].key
      if (!e.who) e.who = people[0].alias
      filled += 1
    } else if (e.who) {
      unresolved += 1
      unknown.set(e.who, (unknown.get(e.who) || 0) + 1)
    }
  }
  return { filled, unresolved, unknown: [...unknown.entries()].sort((a, b) => b[1] - a[1]) }
}

/** 写回 causal.jsonl（原子写） */
export function saveEdges(edges, file = CAUSAL_FILE) {
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, edges.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8')
  fs.renameSync(tmp, file)
}

/** 一个人的所有相关边（按 whoId 查） */
export function edgesOfPerson(key, edges) {
  const rows = edges || readJsonl(CAUSAL_FILE)
  return rows.filter((e) => e && e.whoId === key)
}

export { readJsonl, CAUSAL_FILE, PEOPLE_FILE }
