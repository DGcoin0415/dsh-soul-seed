// 钓鱼记录自动统计（2026-12-17 master 定：钓鱼记录表改自动写）
// 收竿/上鱼回执一到就往 im/shared/资料/钓鱼记录.md 的记录表追一行（按事件 key 去重）
import fs from 'node:fs'
import path from 'node:path'

function fmtTime(ms) {
  const d = new Date(ms + 8 * 3600e3)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`
}

function seasonOf(ms) {
  const m = new Date(ms + 8 * 3600e3).getUTCMonth() + 1
  if (m >= 3 && m <= 5) return '春'
  if (m >= 6 && m <= 8) return '夏'
  if (m >= 9 && m <= 11) return '秋'
  return '冬'
}

export function parseFishingRow({ text, nowMs = Date.now(), stateText = '', key = '' } = {}) {
  const t = String(text || '')
  const st = String(stateText || '')
  const empty = /空竿/.test(t)
  let fish = '空竿'
  if (!empty) {
    const m = t.match(/(?:钓到[了]?|上鱼[：:]?|收获[：:]?|中了)\s*([^，。；\n]{1,30})/)
    fish = m ? m[1].trim() : '-'
  }
  const placeM = st.match(/你在：([^\n（(]+)/)
  const place = placeM ? placeM[1].trim() : (/防波堤/.test(t) ? '海边·北堤（防波堤）' : '-')
  // 天气：从「· 晴 4°C 海风硬 你在：…」里只取天气那一段，别把「你在：…」带进去
  const wxM = st.match(/·\s*((?:晴|雨|多云|阴|雪|雾|风)[^\n·]*?)(?=\s*你在：|\s*·|\n|$)/)
  const weather = wxM ? wxM[1].trim() : '-'
  const baitM = t.match(/(?:用掉[了一]?[只条个份盒]?|用)(活虾饵|沙蚕|鱿鱼条|玉米|蚯蚓|鱼饵)/)
    || st.match(/(?:饵|用的饵)[：:]\s*([^\s，。\n]{1,10})/)
  const bait = baitM ? baitM[1].trim() : '-'
  const nestM = st.match(/(?:窝料|打窝)[：:]\s*([^\s，。\n]{1,12})/)
  const nest = nestM ? nestM[1].trim() : '-'
  const tideM = st.match(/(?:大潮|中潮|小潮)[^\n，。]{0,40}/)
  const tide = tideM ? tideM[0].trim() : '-'
  let price = '-'
  if (!empty) {
    const pm = t.match(/(?:卖|值|价)[了得]?\s*(\d+)\s*贝/)
    if (pm) price = `${pm[1]} 贝`
    else price = '待卖'
  }
  return {
    time: fmtTime(nowMs),
    place,
    season: seasonOf(nowMs),
    weather,
    tide,
    bait,
    nest,
    fish,
    price,
  }
}

export function appendFishingRecord({ imDir = path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'im'), text, nowMs = Date.now(), stateText = '', key = '' } = {}) {
  try {
    const seenFile = path.join(imDir, 'state', 'fish-log-seen.json')
    let seen = {}
    try { seen = JSON.parse(fs.readFileSync(seenFile, 'utf8')) } catch {}
    const dedup = key || `${String(text || '').slice(0, 60)}|${Math.floor(nowMs / 60000)}`
    if (seen[dedup]) return { ok: true, skipped: 'dup' }
    const row = parseFishingRow({ text, nowMs, stateText, key })
    const md = path.join(imDir, 'shared', '资料', '钓鱼记录.md')
    let mdText = ''
    try { mdText = fs.readFileSync(md, 'utf8') } catch {}
    if (!mdText) return { ok: false, why: 'no-record-file' }
    if (!mdText.includes('| 时间 | 堤坝')) return { ok: false, why: 'no-table-header' }
    // 幂等：同一时间+鱼已在表里就不重复写
    const line = `| ${row.time} | ${row.place} | ${row.season} | ${row.weather} | ${row.tide} | ${row.bait} | ${row.nest} | ${row.fish} | ${row.price} |`
    if (mdText.includes(`| ${row.time} |`)) return { ok: true, skipped: 'already-in-table' }
    const marker = '\n## 配比小结'
    const idx = mdText.indexOf(marker)
    const next = idx >= 0 ? mdText.slice(0, idx).replace(/\s*$/, '\n') + line + '\n' + mdText.slice(idx) : mdText.replace(/\s*$/, '\n') + line + '\n'
    fs.writeFileSync(md, next, 'utf8')
    seen[dedup] = nowMs
    try { fs.mkdirSync(path.dirname(seenFile), { recursive: true }); fs.writeFileSync(seenFile, JSON.stringify(seen), 'utf8') } catch {}
    return { ok: true, row }
  } catch (e) {
    return { ok: false, why: String(e?.message || e) }
  }
}
