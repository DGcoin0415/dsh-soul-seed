// 自测：队列串行（2026-12-18 master 定「别再同一秒提交，有延迟的别冲突」）
// 1) 不限速时也一条一条发：上一条回执回来才发下一条（回执触发，不靠固定秒）
// 2) 会话发起的 world_go（wake.masterDest 在）能顶掉 90 秒「不换目的地」旧锁
import assert from 'node:assert'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
// 自测隔离：attention-guard 默认读写真实的 ~/.dsh/yuyu/attention-guard.json，
// 真实运行里 canteen/home 等签名可能已有失败计数，会把自测硬拦成假失败。
// 必须在 import world-queue 之前设好 ATTENTION_GUARD_FILE（guard 在模块顶层读它）。
const TMP_GUARD = path.join(os.tmpdir(), `att-guard-selftest-queue-${process.pid}.json`)
try { fs.rmSync(TMP_GUARD, { force: true }) } catch {}
process.env.ATTENTION_GUARD_FILE = TMP_GUARD
const { createWorldQueue } = await import('./lib/world-queue.mjs')

let pass = 0, fail = 0
const t = async (n, f) => { try { await f(); pass++ } catch (e) { fail++; console.log('✗', n, String(e.message).slice(0, 160)) } }

function makeQ({ masterDest = null, delay = 40 } = {}) {
  const calls = []
  let active = 0, maxActive = 0
  const wake = { masterDest, news: [] }
  const q = createWorldQueue({
    log: () => {}, silent: () => {},
    sendMcpCall: async (tool, args) => {
      active++; maxActive = Math.max(maxActive, active)
      calls.push({ tool, args, at: Date.now(), n: calls.length + 1 })
      await new Promise((r) => setTimeout(r, delay))
      active--
      return { content: [{ text: `ok ${tool}` }] }
    },
    isRateLimited: () => false,
    hasPending: () => null,
    readWake: () => wake,
    saveWake: () => {},
  })
  return { q, calls, maxActive: () => maxActive, wake }
}

await t('不限速时也不叠发：上一条回执回来才发下一条', async () => {
  const { q, calls, maxActive } = makeQ({ delay: 60 })
  const p1 = q.enqueueWorldCall('world_do', { id: 'stretch' }, { waitReceipt: true }).catch(() => {})
  const p2 = q.enqueueWorldCall('world_now', {}).catch(() => {})
  await Promise.all([p1, p2])
  await new Promise((r) => setTimeout(r, 50))
  assert.ok(calls.length >= 2, `只发了 ${calls.length} 条`)
  assert.equal(maxActive(), 1, `同时在途 ${maxActive()} 条（应恒为 1）`)
})

await t('会话发起的 go（masterDest 在）能改道，不被 90 秒旧锁拦', async () => {
  const { q, calls } = makeQ({ masterDest: { place: 'home', at: Date.now() } })
  await q.enqueueWorldCall('world_go', { place: 'canteen' }).catch(() => {})
  await q.enqueueWorldCall('world_go', { place: 'home' }).catch((e) => String(e.message))
  // 入队返回「已排队」不算发出：等队列自己跑完（回执触发）
  await new Promise((r) => setTimeout(r, 400))
  assert.ok(calls.some((c) => c.tool === 'world_go' && c.args.place === 'home'), `改道没发出去：${JSON.stringify(calls)}`)
})

console.log(`${pass}/${pass + fail} 通过`)
if (fail) process.exit(1)
