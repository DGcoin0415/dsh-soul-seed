/**
 * 卖鱼逐条样本（2026-12-06 master 定）：
 * 一条一条卖，把「哪种鱼、多少贝、在哪、什么时候」落盘，攒够再谈规律。
 * 数据：<im>/state/fish-samples.jsonl，一行一条。
 */
import fs from 'node:fs'
import path from 'node:path'

/** 从卖鱼回执里抠出「卖了什么、得到多少贝」；抠不到就存原文摘要，别瞎编。 */
export function parseSellReceipt(text = '') {
  const t = String(text || '')
  const pay = (() => {
    const m = t.match(/(?:得到|卖得|赚了|拿到)\s*(\d+)\s*贝/) || t.match(/(\d+)\s*贝/)
    return m ? Number(m[1]) : null
  })()
  const fish = (() => {
    const m =
      t.match(/(?:卖了|卖掉了?|把)[^\n]*?((?:[\u4e00-\u9fa5]{1,4})?鱼)/) ||
      t.match(/([\u4e00-\u9fa5]{2,5}鱼)/)
    return m ? m[1] : ''
  })()
  const placeM = t.match(/(海鲜排档|铜炉记|鱼市|废品回收站)/)
  return { fish, pay, place: placeM ? placeM[1] : '', raw: t.slice(0, 160) }
}

export function recordSellSample({ imDir, resultText = '', place = '', id = '', log = () => {} } = {}) {
  try {
    if (!imDir) return null
    const r = parseSellReceipt(resultText)
    const rec = {
      at: new Date().toISOString(),
      id: String(id || ''),
      fish: (r.fish || '').replace(/^(一)?条/, ''),
      pay: r.pay,
      place: place || r.place || '',
      raw: r.raw,
    }
    const dir = path.join(imDir, 'state')
    fs.mkdirSync(dir, { recursive: true })
    fs.appendFileSync(path.join(dir, 'fish-samples.jsonl'), JSON.stringify(rec) + '\n', 'utf8')
    log(`卖鱼样本：${rec.fish || rec.id || '?'} ${rec.pay == null ? '价未知' : rec.pay + ' 贝'}`)
    return rec
  } catch (e) {
    log(`卖鱼样本没记上：${e?.message || e}`)
    return null
  }
}
