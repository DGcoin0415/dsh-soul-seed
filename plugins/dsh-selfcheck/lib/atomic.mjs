// 原子写：先写同目录临时文件再 rename，避免写一半断电/崩溃留下半截文件。
// （写法照 dsh-misa-soul/lib/backup.mjs 的 atomicWrite。）
import fs from 'node:fs'
import path from 'node:path'

export function atomicWrite(file, text) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`)
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', flag: 'w' })
    fs.renameSync(tmp, file)
    return true
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }) } catch {}
    throw err
  }
}

export function appendLine(file, line) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.appendFileSync(file, line.endsWith('\n') ? line : line + '\n', 'utf8')
}
