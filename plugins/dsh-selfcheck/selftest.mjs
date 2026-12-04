// dsh-selfcheck 的最小自测：node selftest.mjs
// 覆盖三件事：
//   1) 目录里每个 .js/.mjs 都能过 node --check（语法层）
//   2) 每个文件从本地模块 import 的具名导出真的存在（链接层，修 writeAtomic 那次就是这层坏的）
//   3) atomic.mjs 的 atomicWrite / writeAtomic / atomicWriteJson / getUserId / appendLine 真能干活
//   4) push.mjs 的摘要一行 / 计数抠取 / 收件箱 JSON 格式（不联网、不碰正式数据）
// 任何一项失败退出码 1，全过退出码 0。只写系统临时目录，不碰 selfcheck 正式数据。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)))
const NODE = process.execPath

let pass = 0
let fail = 0
const failures = []

function ok(name) {
  pass += 1
  console.log(`  ok   ${name}`)
}

function bad(name, err) {
  fail += 1
  const detail = err && err.message ? err.message : String(err)
  failures.push(`${name}: ${detail}`)
  console.log(`  FAIL ${name}\n       ${detail}`)
}

function check(name, fn) {
  try {
    fn()
    ok(name)
  } catch (err) {
    bad(name, err)
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed')
}

function listCodeFiles(dir) {
  const out = []
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) out.push(...listCodeFiles(full))
    else if (/\.(mjs|js)$/.test(ent.name)) out.push(full)
  }
  return out
}

const rel = (f) => path.relative(ROOT, f).replace(/\\/g, '/')

// ---------- 1. 语法层 ----------
console.log('[1] node --check')
const files = listCodeFiles(ROOT).filter((f) => f !== path.join(ROOT, 'selftest.mjs'))
for (const f of files) {
  check(`--check ${rel(f)}`, () => {
    const r = spawnSync(NODE, ['--check', f], { encoding: 'utf8' })
    assert(r.status === 0, (r.stderr || r.stdout || '').trim() || `exit ${r.status}`)
  })
}

// ---------- 2. 链接层：具名导入都存在 ----------
console.log('[2] local named imports resolve')
const IMPORT_RE = /import\s*\{([^}]+)\}\s*from\s*['"](\.{1,2}\/[^'"]+)['"]/g
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8')
  let m
  while ((m = IMPORT_RE.exec(src)) !== null) {
    const names = m[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => s.split(/\s+as\s+/)[0].trim())
      .filter((s) => s && s !== 'default')
    const spec = path.resolve(path.dirname(f), m[2])
    check(`${rel(f)} <- ${m[2]} (${names.join(', ')})`, () => {
      assert(fs.existsSync(spec), `target not found: ${spec}`)
      const mod = requireModuleSync(spec)
      for (const n of names) assert(n in mod, `missing export "${n}" from ${rel(spec)}`)
    })
  }
}

// 同步拿模块导出：用子进程 import，避免顶层 await 与缓存互相干扰。
function requireModuleSync(spec) {
  const code = `import * as m from ${JSON.stringify(pathToFileURL(spec).href)}; console.log(JSON.stringify(Object.keys(m)))`
  const r = spawnSync(NODE, ['--input-type=module', '-e', code], { encoding: 'utf8' })
  assert(r.status === 0, `import failed: ${(r.stderr || '').trim()}`)
  const keys = JSON.parse(r.stdout.trim().split(/\r?\n/).pop())
  return Object.fromEntries(keys.map((k) => [k, true]))
}

// ---------- 3. atomic.mjs 行为 ----------
console.log('[3] atomic.mjs behaviour')
const atomic = await import(pathToFileURL(path.join(ROOT, 'lib', 'atomic.mjs')).href)
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-selfcheck-selftest-'))

try {
  check('atomicWrite 写文本并建目录', () => {
    const f = path.join(tmpRoot, 'a', 'b', 'note.txt')
    assert(atomic.atomicWrite(f, 'hello') === true, 'should return true')
    assert(fs.readFileSync(f, 'utf8') === 'hello', 'content mismatch')
    const leftovers = fs.readdirSync(path.dirname(f)).filter((n) => n.endsWith('.tmp'))
    assert(leftovers.length === 0, `tmp files left: ${leftovers.join(',')}`)
  })

  check('writeAtomic 是 atomicWrite 的别名且可写', () => {
    assert(typeof atomic.writeAtomic === 'function', 'writeAtomic is not exported')
    assert(atomic.writeAtomic === atomic.atomicWrite, 'writeAtomic should alias atomicWrite')
    const f = path.join(tmpRoot, 'alias.txt')
    atomic.writeAtomic(f, 'via alias')
    assert(fs.readFileSync(f, 'utf8') === 'via alias', 'alias write failed')
  })

  check('atomicWriteJson 写合法 JSON 且覆盖不残留', () => {
    const f = path.join(tmpRoot, 'state', 'x.json')
    atomic.atomicWriteJson(f, { a: 1, cn: '中文' })
    const obj = JSON.parse(fs.readFileSync(f, 'utf8'))
    assert(obj.a === 1 && obj.cn === '中文', 'round-trip mismatch')
    assert(fs.readFileSync(f, 'utf8').endsWith('\n'), 'should end with newline')
    atomic.atomicWriteJson(f, { a: 2 })
    assert(JSON.parse(fs.readFileSync(f, 'utf8')).a === 2, 'overwrite failed')
    const leftovers = fs.readdirSync(path.dirname(f)).filter((n) => n.endsWith('.tmp'))
    assert(leftovers.length === 0, `tmp files left after overwrite: ${leftovers.join(',')}`)
  })

  check('getUserId 稳定、非空、有兜底', () => {
    const a = atomic.getUserId()
    const b = atomic.getUserId()
    assert(typeof a === 'string' && a.length > 0, 'empty user id')
    assert(a === b, 'not stable across calls')
    assert(a.trim() === a, 'should be trimmed')
  })

  check('appendLine 追加并补换行', () => {
    const f = path.join(tmpRoot, 'log', 'h.jsonl')
    atomic.appendLine(f, 'one')
    atomic.appendLine(f, 'two\n')
    assert(fs.readFileSync(f, 'utf8') === 'one\ntwo\n', 'append content mismatch')
  })

  check('atomicWrite 失败会抛错并清理临时文件', () => {
    const dir = path.join(tmpRoot, 'ro')
    fs.mkdirSync(dir, { recursive: true })
    const target = path.join(dir, 'is-a-dir')
    fs.mkdirSync(target) // rename 到目录上必失败
    let threw = false
    try {
      atomic.atomicWrite(target, 'x')
    } catch {
      threw = true
    }
    assert(threw, 'should throw when target cannot be replaced')
    const leftovers = fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))
    assert(leftovers.length === 0, `tmp files left after failure: ${leftovers.join(',')}`)
  })
} finally {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch {}
}

// ---------- 4. push.mjs：摘要一行 + 收件箱格式 ----------
console.log('[4] push.mjs summary + inbox')
const push = await import(pathToFileURL(path.join(ROOT, 'lib', 'push.mjs')).href)
const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-selfcheck-push-'))

try {
  check('buildSummaryLine：全过拼「正常」+「bom 0 处」', () => {
    const line = push.buildSummaryLine(
      [
        { target: 'plugins', ok: true, tail: [] },
        { target: 'scan', ok: true, tail: [] },
        { target: 'tree', ok: true, tail: [] },
        { target: 'bom', ok: true, tail: ['✓ 没发现问题'] },
        { target: 'path', ok: true, tail: [] },
      ],
      '2026-12-03 04:30:04',
    )
    assert(
      line === '自检 12-03：plugins 正常 · scan 正常 · tree 正常 · bom 0 处 · path 正常',
      'unexpected: ' + line,
    )
  })

  check('buildSummaryLine：bom 有问题写处数', () => {
    const line = push.buildSummaryLine(
      [{ target: 'bom', ok: false, tail: ['发现 2 处：', '- [多余 BOM] a.json'] }],
      '2026-12-03 15:43:54',
    )
    assert(line === '自检 12-03：bom 2 处', 'unexpected: ' + line)
  })

  check('extractCount：抠「发现 N 处 / 有问题（N 项）」', () => {
    assert(push.extractCount(['发现 3 处：']) === 3, '发现 N 处')
    assert(push.extractCount(['结论：有问题（2 项）']) === 2, '有问题（N 项）')
    assert(push.extractCount(['没发现问题']) === null, '没有数字时应为 null')
  })

  check('writeInboxFile：JSON 格式和 notify 收件箱一致', () => {
    const file = push.writeInboxFile(tmpWs, '自检 12-03 测试')
    assert(file && fs.existsSync(file), '收件箱文件没写出来')
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert(raw.text === '自检 12-03 测试', 'text 不对：' + raw.text)
    assert(raw.source === 'selfcheck', 'source 不对：' + raw.source)
    assert(raw.session === '', 'session 应为空串')
    assert(/^\d+-[0-9a-f]{8}\.json$/.test(path.basename(file)), '文件名不对：' + path.basename(file))
    assert(path.basename(path.dirname(file)) === '.notify-outbox', '目录应为 .notify-outbox')
  })
} finally {
  try { fs.rmSync(tmpWs, { recursive: true, force: true }) } catch {}
}

// ---------- 结论 ----------
console.log(`\nselfcheck selftest: ${pass} passed, ${fail} failed`)
if (fail > 0) {
  console.log('\nfailures:')
  for (const f of failures) console.log(` - ${f}`)
}
process.exit(fail === 0 ? 0 : 1)
