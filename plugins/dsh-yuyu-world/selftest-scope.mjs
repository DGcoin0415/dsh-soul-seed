/**
 * 自测：接线体检（2026-12-04 master 定：全部查一遍，防 planner-wake 那种拆分漏接）
 *
 * 三查：
 *  ① 作用域扫描：引用了、但文件里既没声明、也没 import、也没参数传入（ReferenceError 炸弹）；
 *  ② import/export 一致性：import 的具名导出在目标模块里是否真存在（undefined 炸弹）；
 *  ③ 工厂返回解构：index.js 从 makeXxx() 返回对象里解构的名字，工厂是否真的返回了。
 *
 * 退出码非 0 = 有问题。Acorn 找不到时跳过（不算失败）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function loadAcorn() {
  const tries = [
    () => createRequire(path.join(__dirname, 'package.json'))('acorn'),
    () => createRequire('C:/Users/Administrator/.dsh/profiles/desktop/')('acorn'),
    () => createRequire(path.join(process.env.USERPROFILE || 'C:/Users/Administrator', '.dsh', 'profiles', 'desktop', 'package.json'))('acorn'),
  ]
  for (const t of tries) {
    try {
      return t()
    } catch {}
  }
  return null
}

const acorn = loadAcorn()
if (!acorn) {
  console.log('跳过：本机没找到 acorn（作用域扫描需要它）')
  process.exit(0)
}

const files = [path.join(__dirname, 'index.js')]
for (const f of fs.readdirSync(path.join(__dirname, 'lib')).filter((x) => x.endsWith('.mjs'))) files.push(path.join(__dirname, 'lib', f))

const GLOBALS = new Set([
  // 2026-12-09 加：import.meta.url 的 meta 不是变量
  'meta',
  'console', 'JSON', 'Math', 'Object', 'Array', 'String', 'Number', 'Boolean', 'Symbol', 'BigInt', 'Date', 'RegExp',
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'Promise', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Proxy', 'Reflect',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'queueMicrotask',
  'process', 'require', 'module', 'exports', '__dirname', '__filename', 'URL', 'URLSearchParams', 'TextEncoder',
  'TextDecoder', 'AbortController', 'AbortSignal', 'structuredClone', 'globalThis', 'Buffer', 'Intl', 'undefined', 'NaN',
  'Infinity', 'arguments', 'this', 'import', 'global', 'fetch', 'Headers', 'Request', 'Response', 'FormData', 'Blob',
])

function walk(node, cb, parent = null) {
  if (!node || typeof node.type !== 'string') return
  cb(node, parent)
  for (const key of Object.keys(node)) {
    if (key === 'type' || key === 'start' || key === 'end') continue
    const v = node[key]
    if (Array.isArray(v)) for (const c of v) walk(c, cb, node)
    else if (v && typeof v.type === 'string') walk(v, cb, node)
  }
}

function patNames(p, out) {
  if (!p) return
  switch (p.type) {
    case 'Identifier': out.add(p.name); break
    case 'ObjectPattern': for (const prop of p.properties) { if (prop.type === 'RestElement') patNames(prop.argument, out); else patNames(prop.value, out) } break
    case 'ArrayPattern': for (const el of p.elements) patNames(el, out); break
    case 'RestElement': patNames(p.argument, out); break
    case 'AssignmentPattern': patNames(p.left, out); break
    default: break
  }
}

// 2026-12-17 修：以前只扫本文件的 export，`export * from '...'` 再导出一律看不见，
// 把 remind.mjs 这类转发层误报成「import 了没 export」（13 处假阳）。现在递归展开再导出。
function exportsOf(file, seen = new Set()) {
  const abs = path.resolve(file)
  if (seen.has(abs)) return new Set()
  seen.add(abs)
  const t = fs.readFileSync(abs, 'utf8')
  const out = new Set()
  for (const m of t.matchAll(/export\s+(?:async\s+)?function\s+([\w$]+)/g)) out.add(m[1])
  for (const m of t.matchAll(/export\s+(?:const|let|var)\s+([\w$]+)/g)) out.add(m[1])
  for (const m of t.matchAll(/export\s+class\s+([\w$]+)/g)) out.add(m[1])
  for (const m of t.matchAll(/export\s*\{([^}]+)\}/g)) {
    for (const part of m[1].split(',')) {
      const n = part.trim().split(/\s+as\s+/).pop().trim()
      if (n) out.add(n)
    }
  }
  if (/export\s+default/.test(t)) out.add('default')
  // export * from './x.mjs'：把目标模块的具名导出（不含 default）并进来
  for (const m of t.matchAll(/export\s*\*\s*from\s+['"]([^'"]+)['"]/g)) {
    const target = path.resolve(path.dirname(abs), m[1])
    if (!fs.existsSync(target)) continue
    for (const n of exportsOf(target, seen)) {
      if (n !== 'default') out.add(n)
    }
  }
  // export * as ns from './x.mjs'：导出的是命名空间名
  for (const m of t.matchAll(/export\s*\*\s+as\s+([\w$]+)\s+from\s+['"]([^'"]+)['"]/g)) out.add(m[1])
  return out
}

let total = 0

// ① 作用域扫描
for (const file of files) {
  const code = fs.readFileSync(file, 'utf8')
  let ast
  try {
    ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true })
  } catch (e) {
    console.log('[解析失败]', path.relative(__dirname, file), e.message)
    total++
    continue
  }
  const declared = new Set()
  walk(ast, (n) => {
    if (n.type === 'VariableDeclarator') patNames(n.id, declared)
    else if (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression') {
      if (n.id) declared.add(n.id.name)
      for (const p of n.params || []) patNames(p, declared)
    } else if (n.type === 'ClassDeclaration' || n.type === 'ClassExpression') { if (n.id) declared.add(n.id.name) }
    else if (n.type === 'ImportDeclaration') for (const s of n.specifiers) declared.add(s.local.name)
    else if (n.type === 'CatchClause') patNames(n.param, declared)
  })
  const refs = new Map()
  walk(ast, (n, parent) => {
    if (n.type !== 'Identifier' || !parent) return
    if (parent.type === 'MemberExpression' && parent.property === n && !parent.computed) return
    if (parent.type === 'Property' && parent.key === n && !parent.computed && parent.shorthand !== true) return
    if ((parent.type === 'MethodDefinition' || parent.type === 'PropertyDefinition') && parent.key === n) return
    if (parent.type === 'ImportSpecifier' || parent.type === 'ExportSpecifier' || parent.type === 'ImportDefaultSpecifier' || parent.type === 'ImportNamespaceSpecifier') return
    if (parent.type === 'VariableDeclarator' && parent.id === n) return
    if ((parent.type === 'FunctionDeclaration' || parent.type === 'FunctionExpression' || parent.type === 'ClassDeclaration' || parent.type === 'ClassExpression') && parent.id === n) return
    if (parent.type === 'LabeledStatement' || parent.type === 'BreakStatement' || parent.type === 'ContinueStatement') return
    if (parent.type === 'ObjectPattern' || parent.type === 'ArrayPattern' || parent.type === 'RestElement' || parent.type === 'AssignmentPattern') return
    if (GLOBALS.has(n.name)) return
    refs.set(n.name, (refs.get(n.name) || 0) + 1)
  })
  const undef = [...refs.keys()].filter((n) => !declared.has(n)).sort()
  if (undef.length) {
    console.log('[未声明]', path.relative(__dirname, file), '→', undef.join(', '))
    total += undef.length
  }
}

// ② import/export 一致性
for (const file of files) {
  const t = fs.readFileSync(file, 'utf8')
  const re = /import\s*(\{([^}]+)\}|\*\s*as\s+([\w$]+)|([\w$]+))\s*from\s+['"]([^'"]+)['"]/g
  let m
  while ((m = re.exec(t))) {
    const spec = m[5]
    if (!spec.startsWith('.')) continue
    const target = path.resolve(path.dirname(file), spec)
    if (!fs.existsSync(target)) {
      console.log('[import 缺文件]', path.relative(__dirname, file), '->', spec)
      total++
      continue
    }
    const ex = exportsOf(target)
    if (m[2]) {
      for (const part of m[2].split(',')) {
        const name = part.trim().split(/\s+as\s+/)[0].trim()
        if (!name || name === 'type') continue
        if (!ex.has(name)) {
          console.log('[import 了没 export 的名字]', path.relative(__dirname, file), '->', spec, ':', name)
          total++
        }
      }
    }
    if (m[4] && !ex.has('default')) {
      console.log('[import default 但没 export default]', path.relative(__dirname, file), '->', spec)
      total++
    }
  }
}

// ③ 工厂返回解构
{
  const idx = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8')
  const factorySrc = {}
  for (const f of fs.readdirSync(path.join(__dirname, 'lib')).filter((x) => x.endsWith('.mjs'))) {
    const t = fs.readFileSync(path.join(__dirname, 'lib', f), 'utf8')
    for (const m of t.matchAll(/export function (make[\w$]+)/g)) factorySrc[m[1]] = t
  }
  const varToFactory = {}
  for (const m of idx.matchAll(/const\s+([\w$]+)\s*=\s*(make[\w$]+)\s*\(/g)) varToFactory[m[1]] = m[2]
  for (const [varName, factory] of Object.entries(varToFactory)) {
    const re = new RegExp('const\\s*\\{([^}]+)\\}\\s*=\\s*' + varName + '\\b')
    const m = idx.match(re)
    if (!m) continue
    const wanted = m[1].split(/[,\n]/).map((s) => s.trim().split(':')[0].trim()).filter((s) => /^[A-Za-z_$][\w$]*$/.test(s))
    const src = factorySrc[factory]
    if (!src) continue
    // 宽松判定：名字在工厂文件里以「对象键」或「函数声明」形式出现就算返回了（避嵌套 return 的误报）
    const missing = wanted.filter((n) => !new RegExp('(^|[\\s{,(])' + n + '\\s*[:,}]').test(src) && !new RegExp('function\\s+' + n + '\\b').test(src))
    if (missing.length) {
      console.log('[解构了但工厂没返回]', varName, '=', factory, '缺:', missing.join(', '))
      total++
    }
  }
}

console.log(total ? `\n接线体检：${total} 处问题（要修）` : '\n✓ 接线体检通过：作用域 / import-export / 工厂返回解构 三项都没有问题')
process.exit(total ? 1 : 0)
