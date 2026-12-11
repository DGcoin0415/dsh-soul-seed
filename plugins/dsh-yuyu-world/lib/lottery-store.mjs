// 2026-12-12 master 定：刮刮乐「一周三天、一天 3 张」要能真判，就得有自己的记账。
// 每刮一张记一行，判的时候读回来喂给 task-gates.lotteryAllowed（判据只有那一份）。
import fs from 'node:fs'
import path from 'node:path'

function file(dir) { return path.join(dir, 'state', 'lottery.jsonl') }

export function readLottery(dir) {
  try {
    const f = file(dir)
    if (!fs.existsSync(f)) return []
    return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => {
      try { return JSON.parse(l) } catch { return null }
    }).filter(Boolean)
  } catch { return [] }
}

export function noteLottery(dir, date, count = 1) {
  try {
    const f = file(dir)
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.appendFileSync(f, JSON.stringify({ date, count, at: Date.now() }) + '\n', 'utf8')
  } catch { /* 记不上就不挡事 */ }
}
