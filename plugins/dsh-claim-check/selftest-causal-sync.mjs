// selftest-causal-sync.mjs — 因果自动回填的节流与起进程（2026-12-18 master 定）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { syncCausal, CAUSAL_SYNC_GAP_MS } from './lib/causal-sync.mjs'

let pass = 0, fail = 0
const t = (name, ok) => { if (ok) { pass++; console.log('PASS ' + name) } else { fail++; console.log('FAIL ' + name) } }

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'causal-sync-'))
const stateDir = path.join(dir, 'state')
fs.writeFileSync(path.join(dir, 'causal-backfill.mjs'), '// stub\n')
let calls = 0
const spawnFn = () => { calls++; return { unref() {} } }

const a = syncCausal({ imDir: dir, stateDir, now: 1000000, spawnFn })
t('第一次起进程', a.ran === true && calls === 1)
const b = syncCausal({ imDir: dir, stateDir, now: 1000000 + 10 * 60_000, spawnFn })
t('10 分钟内不再起', b.ran === false && calls === 1)
const c = syncCausal({ imDir: dir, stateDir, now: 1000000 + 20 * 60_000, spawnFn })
t('20 分钟仍不起', c.ran === false && calls === 1)
const d = syncCausal({ imDir: dir, stateDir, now: 1000000 + CAUSAL_SYNC_GAP_MS + 1000, spawnFn })
t('过了 55 分钟再起', d.ran === true && calls === 2)
const e = syncCausal({ imDir: path.join(dir, 'nope'), stateDir, now: 9, spawnFn })
t('脚本不在就不起', e.ran === false && calls === 2)

try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
