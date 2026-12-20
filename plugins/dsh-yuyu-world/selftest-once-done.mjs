// 自测：在家「一天一遍」的完成账（2026-12-13 master 定）
// 要证的：只有「真做完」的回执才记账；中断回执不算；跨天自动清空。
import assert from 'node:assert'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'once-done-'))
process.env.USERPROFILE = tmp
process.env.HOME = tmp

const { isFinishReceipt, markOnceDone, isOnceDone, recordOnceFromReceipt, ONCE_A_DAY } = await import('./lib/once-done.mjs')

let pass = 0
const ok = (name, cond) => { assert.ok(cond, name); pass += 1; console.log('  ok', name) }

// 1. 完成回执认得出
ok('洗好了 = 完成', isFinishReceipt('洗好了，水池收拾干净'))
ok('做好了 = 完成', isFinishReceipt('02:03 做好了：白米饭'))
ok('结束了 = 完成', isFinishReceipt('02:19 吃白米饭结束了'))
ok('打扫干净 = 完成', isFinishReceipt('打扫干净了'))

// 2. 中断回执不算（这条就是今天那个 bug）
ok('没做完就停了 ≠ 完成', !isFinishReceipt('洗碗没做完就停了'))
ok('没吃完就走 ≠ 完成', !isFinishReceipt('吃白米饭没吃完就走了'))
ok('空文本 ≠ 完成', !isFinishReceipt(''))
ok('排队未确认 ≠ 完成', !isFinishReceipt('已排队·未确认'))

// 3. 记账 / 查询
ok('洗碗今天没做过', !isOnceDone('dishes'))
ok('做完记一笔', markOnceDone('dishes'))
ok('洗碗今天做过了', isOnceDone('dishes'))
ok('别的还没做过', !isOnceDone('bath'))
ok('不在名单的不记账', !markOnceDone('whatever'))

// 4. 回执入口：完成的记，中断的不记
ok('打扫完成记上', recordOnceFromReceipt('clean', '打扫干净了'))
ok('打扫已做过', isOnceDone('clean'))
ok('整理中断不记', !recordOnceFromReceipt('tidy', '整理东西没做完就停了'))
ok('整理没做过', !isOnceDone('tidy'))

// 5. 跨天清空
const file = path.join(tmp, '.dsh', 'yuyu', 'state', 'once-done.json')
const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
raw.day = '2000-01-01'
fs.writeFileSync(file, JSON.stringify(raw), 'utf8')
ok('隔天自动不算做过', !isOnceDone('dishes'))

ok('名单覆盖洗碗', Boolean(ONCE_A_DAY['dishes']))

console.log(`\n自测通过 ${pass} 条`)
