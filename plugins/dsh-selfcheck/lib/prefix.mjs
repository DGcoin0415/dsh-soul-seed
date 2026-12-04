// 注入前缀监视：规则文字改一个字，系统提示前缀就变，整段缓存作废。
// 这里只做一件事——把「注入源文件」的字数/哈希拍个快照，跟上次比，告诉你变了多少、变在哪。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const STATE = () => path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'selfcheck', 'prefix-snapshot.json')

export function prefixFiles(dir) {
  const im = path.join(path.dirname(dir), '..', 'im')
  const base = fs.existsSync(im) ? im : path.resolve(dir, '..', '..', '..')
  return [
    path.join(base, 'AGENTS.md'),
    path.join(base, 'shared', '资料', '说话规矩.md'),
    path.join(base, 'SHARED-STATE.md'),
    path.join(base, 'shared', '资料', '鱼世界守则.md'),
  ]
}

function readAll(files) {
  const out = []
  for (const f of files) {
    let text = ''
    try {
      text = fs.readFileSync(f, 'utf8')
    } catch {}
    out.push({ file: f, chars: text.length, hash: crypto.createHash('sha1').update(text).digest('hex').slice(0, 12) })
  }
  return out
}

export function checkPrefix(dir, save = true) {
  const files = prefixFiles(dir)
  const now = readAll(files)
  const total = now.reduce((s, x) => s + x.chars, 0)
  let prev = null
  try {
    prev = JSON.parse(fs.readFileSync(STATE(), 'utf8'))
  } catch {}
  const lines = []
  if (!prev) {
    lines.push('第一次拍快照，没有可比的上次。')
  } else {
    const before = new Map((prev.files || []).map((x) => [x.file, x]))
    let changed = 0
    for (const x of now) {
      const old = before.get(x.file)
      if (!old) {
        lines.push(`新增 ${path.basename(x.file)}（${x.chars} 字）`)
        changed += 1
        continue
      }
      if (old.hash !== x.hash) {
        const delta = x.chars - old.chars
        lines.push(`改了 ${path.basename(x.file)}：${old.chars} → ${x.chars} 字（${delta >= 0 ? '+' : ''}${delta}）`)
        changed += 1
      }
    }
    lines.push(changed ? `注入变了 ${changed} 处，本轮起缓存整段重算（约 ${prev.total ?? '?'} → ${total} 字）。` : '注入没变，缓存前缀可以复用。')
  }
  const snap = { at: new Date().toISOString(), total, files: now }
  if (save) {
    try {
      fs.mkdirSync(path.dirname(STATE()), { recursive: true })
      fs.writeFileSync(STATE(), JSON.stringify(snap, null, 2))
    } catch {}
  }
  lines.push(`当前注入源合计 ${total} 字（${now.map((x) => path.basename(x.file)).join('、')}）。`)
  lines.push('改的时候往末尾追加，别插中间——改得越靠前，作废的越多。')
  return { ok: true, text: lines.join('\n') }
}
