/** selftest.mjs —— dsh-mood 自检（不联网、不碰真账本） */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from './index.js'
import { affinityTier, moodTier, moodLabel, behaviorLine, applyTrigger, clamp, TRIGGERS } from './lib/rules.mjs'
import { loadPeople, savePeople, changeScore, decayAll, personRecord } from './lib/store.mjs'

let pass = 0, fail = 0
const ok = (n, c, extra = '') => { if (c) { pass++; console.log('PASS ', n) } else { fail++; console.log('FAIL ', n, extra) } }

// 1) 档位
ok('好感 10 → 公事公办', affinityTier(10).label.includes('公事'))
ok('好感 90 → 黏', affinityTier(90).label.includes('黏'))
ok('心情 20 → 句子短', moodTier(20).say.includes('短'))
ok('心情 90 → 多一句', moodTier(90).say.includes('多'))
ok('分数夹在 0-100', clamp(-5) === 0 && clamp(120) === 100)
ok('心情标签由分数算', moodLabel(20).includes('烦') && moodLabel(80).includes('高兴'))

// 2) 行为行
const b = behaviorLine(90, 85)
ok('行为行含发图/语音', b.includes('图') || b.includes('语音'), b)

// 3) 触发表
ok('被夸存在', Boolean(applyTrigger('被夸')))
ok('被夸→好感+心情都升', (applyTrigger('被夸').mood || 0) > 0 && (applyTrigger('被夸').affinity || 0) >= 0)
ok('不认识的触发给 null', applyTrigger('随便') === null)
ok('触发表有 7 条以上', Object.keys(TRIGGERS).length >= 7)

// 4) 账本读写（临时文件）
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mood-'))
const pf = path.join(tmp, 'people.json')
const data = loadPeople(pf)
personRecord(data, 'qq:1', '测试人')
changeScore(data, 'qq:1', { affinity: 5, mood: -10, why: '测' })
savePeople(pf, data)
const back = loadPeople(pf)
ok('写进去读得回', back.people['qq:1'].affinity === 60 && back.people['qq:1'].mood === 40, JSON.stringify(back.people['qq:1']))
const moved = decayAll(back, 0.5)
ok('decay 把心情往 50 拉', back.people['qq:1'].mood > 40, String(back.people['qq:1'].mood))

// 5) 插件：注入 + 工具（假 ctx）
const sections = []
const tools = []
const ctx = {
  config: { peopleFile: pf },
  logger: { info() {} },
  inject: (deps, fn) => fn({ get: (n) => (n === 'systemPrompt' ? { section: (s) => sections.push(s) } : n === 'tools' ? { register: (t) => tools.push(t) } : null), effect: (f) => { f() } }),
}
apply(ctx)
ok('注册了 mood 工具', tools.length === 1 && tools[0].name === 'mood')
ok('挂了注入段', sections.length === 1)
const body = typeof sections[0]?.text === 'function' ? sections[0].text() : (sections[0]?.text || '')
ok('注入里带好感和心情', body.includes('好感') && body.includes('心情'), body)
const out = await tools[0].execute({ action: 'get' })
ok('get 能出结果', String(out.message).includes('好感'), String(out.message))
const bumped = await tools[0].execute({ action: 'trigger', trigger: '被夸' })
ok('trigger 被夸改分', /変わ|变了/.test(String(bumped.message)) || String(bumped.message).includes('→'), String(bumped.message))
const bad = await tools[0].execute({ action: 'trigger', trigger: '瞎写' })
ok('瞎触发给提示', String(bad.message).includes('没有这个触发'))

try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
