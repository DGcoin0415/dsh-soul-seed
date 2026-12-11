import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { subjectFromConfig, loadConfigSubjects, SUBJECTS_FILE } from './lib/subjects.mjs'

const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + ' ' + m)

const tmp = path.join(os.tmpdir(), `evolve-cfg-${Date.now()}`)
fs.mkdirSync(tmp, { recursive: true })

// 造一份日志 + 状态，模拟「别的插件」
const logFile = path.join(tmp, 'boot.log')
fs.writeFileSync(logFile, ['2026-12-09 空转了一下', '2026-12-09 失败：发不出去', '2026-12-09 失败：又失败'].join('\n'), 'utf8')
const stateFile = path.join(tmp, 'state.json')
fs.writeFileSync(stateFile, JSON.stringify({ config: { gapMin: 4 }, lastNowText: '做过 早报推送' }), 'utf8')

const cfg = {
  name: 'notify',
  title: '推送',
  stateFile,
  logFiles: [logFile],
  configPath: 'config',
  paramBounds: { gapMin: [2, 15] },
  stateDir: tmp,
  suggestFile: path.join(tmp, 'suggest.md'),
  patterns: { idle: ['空转'], cmdFail: ['失败'] },
  routines: [{ name: '早报', test: '早报' }],
  didRegex: '做过\\s*([^\\n]*)',
}

// 1) 转成主体
const s = subjectFromConfig(cfg)
ok(Boolean(s), '配置转主体')
ok(s.name === '推送', '名字取 title')
ok(s.paramBounds.gapMin[0] === 2 && s.paramBounds.gapMin[1] === 15, '参数界读对了')
ok(s.routines.length === 1 && s.routines[0].test instanceof RegExp, '固定点转成正则')

// 2) 收证据
const ev = s.collect({ day: '2026-12-09', now: Date.now() })
ok(ev.logLines.length === 3, '读日志')
ok(ev.state.config.gapMin === 4, '读状态')
ok(ev.did === '早报推送', '按 didRegex 抠做过')

// 3) 引擎能用它跑（日志要多到能触发诊断阈值）
const manyLog = path.join(tmp, 'many.log')
fs.writeFileSync(manyLog, Array.from({ length: 30 }, (_, i) => (i % 2 ? '2026-12-09 失败：发不出去' : '2026-12-09 空转了一下')).join('\n'), 'utf8')
const s2 = subjectFromConfig({ ...cfg, logFiles: [manyLog] })
const { runEvolution } = await import('./lib/engine.mjs')
const state = { config: { gapMin: 4 } }
const r = runEvolution({ subject: s2, state, day: '2026-12-09', now: Date.now() })
ok(r.findings.length >= 1, '配置主体也能诊断出问题')
ok(state.config.gapMin > 4 || r.applied.length === 0, '参数按界内处理')

// 4) 配置加载
const cfgFile = path.join(tmp, 'subjects.json')
fs.writeFileSync(cfgFile, JSON.stringify({ subjects: [cfg] }), 'utf8')
const list = loadConfigSubjects(cfgFile)
ok(list.length === 1 && list[0].name === '推送', '从配置文件加载主体')

// 5) 缺 name 的条目被丢掉
fs.writeFileSync(cfgFile, JSON.stringify({ subjects: [{ title: '没名字' }] }), 'utf8')
ok(loadConfigSubjects(cfgFile).length === 0, '没名字的条目丢掉')

console.log(`（默认配置路径：${SUBJECTS_FILE}）`)
