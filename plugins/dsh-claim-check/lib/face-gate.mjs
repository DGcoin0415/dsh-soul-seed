// 看面 / 因果硬闸（2026-12-19 master 定：带上了要用，合适的时机用）
// 思路：动作前把「现场事实」算出来，再用数据化规则过一遍；命中就硬拦并说清因为什么。
// 规则存在 ~/.dsh/claim-check/face-rules.json；没这个文件就用 DEFAULT_RULES。
// 规则是白名单谓词，不做 eval：when 只认 tool/action/place/by/batteryBelow/charging/bikeAway/placeIn。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const RULES_FILE = path.join(os.homedir(), '.dsh', 'claim-check', 'face-rules.json');
export const FACT_JSON = path.join(os.homedir(), '.dsh', 'yuyu', 'wake.json');

// 鱼世界贴单店（跟 delivery-window 的 SPOT 同一批；这里只用于「车在充电别跑贴单店」）
const SPOT_PLACES = ['laojie-noodle', 'seafood', 'cafe-corner', 'wanli', 'bbq', 'milk-tea', 'canteen', 'north-snack'];

// 2026-12-19 master 纠：电量不设「不到六成不能骑/不能去」的硬拦——暂时不用就充得越多越好；
// 真要用，电够这趟就走（例：晚上回家够跑两单，就先去跑两单再回家）；
// 电不够又得出去，就先在充电的地方打工（两班）充到差不多再走。
// 这条是策略不是「面没查」的错，交给 prompts/出行计划去提醒；看面闸只留真正一票否决的规则。
export const DEFAULT_RULES = [
  // 通用兜底（2026-12-20 master 定：带上为主、拦截兜底）。按 12-19 新电量策略：不用车尽量充；要用车够这趟就走；不够先就地充电/打两班再走。
  {
    id: 'F1', level: 'P1', title: '车不在身边却要骑车出门',
    when: { tool: 'world_go', by: 'ebike', bikeAway: true },
    message: '车不在你身边（停在别处/还在充电）——先取车，或改走路/公交，别硬发 world_go by=ebike。',
  },
  {
    id: 'F2', level: 'P1', title: '电太低别骑远',
    when: { tool: 'world_go', by: 'ebike', batteryBelow: 20 },
    message: '电不到 20% 了，骑不远：先就地充电（或在充电地打两班、充得差不多再走）；够近就改走路。',
  },
];

export function readFacts(file = FACT_JSON) {
  const facts = { battery: null, place: '', charging: false, bikePlace: '', at: 0 };
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const t = String(j.lastNowText || '');
    const b = t.match(/电还有\s*(\d+)%/);
    if (b) facts.battery = Number(b[1]);
    const p = t.match(/你在：([^·\n]+)/);
    if (p) facts.place = p[1].trim();
    facts.charging = /充电中|在充电/.test(t);
    const bp = t.match(/电动车：停在([^（(·\n]+)/);
    if (bp) facts.bikePlace = bp[1].trim();
    facts.at = Number(j.lastNowAt || 0);
    if (j.lastFail && j.lastFail.at) facts.lastFail = { at: Number(j.lastFail.at), err: String(j.lastFail.err || ''), sig: String(j.lastFail.sig || '') };
    if (j.lastFail && j.lastFail.at) facts.lastFail = { sig: String(j.lastFail.sig || ''), at: Number(j.lastFail.at), err: String(j.lastFail.err || '') };
  } catch { /* 没状态就当没事实 */ }
  facts.bikeAway = !!(facts.bikePlace && facts.place && !facts.place.includes(facts.bikePlace) && !facts.bikePlace.includes(facts.place));
  return facts;
}

export const ACTIONS_FILE = path.join(os.homedir(), '.dsh', 'yuyu', 'action-ok.jsonl');

// 动作前连续性四查（2026-12-20 master 定）：把「自相矛盾 / 时空 / 因果 / 事件顺序」从回话搬到动作前，
// 用现场事实 + 最近动作回执对照。只认能明确判定的，判不准不拦。
export function checkActionContinuity({ tool, args, facts, now = Date.now(), actionsFile = ACTIONS_FILE } = {}) {
  const t = String(tool || '')
  const a = args || {}
  const f = facts || readFacts()
  const isGo = t === 'world_go' || (t === 'yuyu' && a.action === 'go')
  const isDo = t === 'world_do' || (t === 'yuyu' && a.action === 'do')
  const id = String(a.id || '')
  const place = String(a.place || '')
  // 最近动作（按时间正序，取最后几条）
  let recent = []
  try {
    const lines = fs.readFileSync(actionsFile, 'utf8').trim().split('\n').slice(-20)
    recent = lines.map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  } catch { /* 没回执就只查事实面 */ }
  const last = recent[recent.length - 1]
  const lastAt = last ? Number(last.at || 0) : 0
  const fresh = lastAt && now - lastAt <= 3 * 60_000
  // 事件/自相矛盾：刚发过同一条动作还在回执期（3 分钟内同 tool+参数）→ 重发
  if (last && fresh) {
    const lt = String(last.tool || '')
    const la = last.args || {}
    const same = (lt === 'world_go' && isGo && String(la.place || '') === place)
      || (lt === 'world_do' && isDo && String(la.id || '') === id)
    if (same) return { deny: true, ruleId: 'AC1', reason: `【动作连续性 AC1】3 分钟内刚发过同一条（${lt} ${JSON.stringify(la)}），等回执再发或换路。` }
  }
  // 自相矛盾（2026-12-20 master 修）：只拦 A→B→A 来回跳，不拦「刚发完就改去新的地方」（改主意算新决定）。
  // 3 分钟内目的地序列里，若这次要去的 place 之前已经去过一次（A→B 后又回 A）才拦。
  if (last && fresh && isGo && last.tool === 'world_go') {
    const lp = String((last.args || {}).place || '')
    if (lp && place && lp !== place) {
      const earlier = recent.slice(0, -1).reverse().find((r) => r && r.tool === 'world_go'
        && now - Number(r.at || 0) <= 3 * 60_000 && String((r.args || {}).place || '') === place)
      if (earlier) {
        return { deny: true, ruleId: 'AC2', reason: `【动作连续性 AC2】${Math.round((now - lastAt) / 60000)} 分钟内刚在 ${place}→${lp} 之间来回跳，又要回 ${place}——先确认目的地，别打转。` }
      }
    }
  }
  // 时空：action 里带了 at（HH:MM）跟现在差超过 15 分钟
  const at = String(a.at || a.time || '')
  const m = at.match(/^(\d{1,2}):(\d{2})$/)
  if (m) {
    const d0 = new Date(now); const mins = d0.getHours() * 60 + d0.getMinutes()
    const want = Number(m[1]) * 60 + Number(m[2])
    if (Math.abs(want - mins) > 15) return { deny: true, ruleId: 'AC3', reason: `【动作连续性 AC3】动作写的时点是 ${at}，现在 ${String(d0.getHours()).padStart(2, '0')}:${String(d0.getMinutes()).padStart(2, '0')}，差超过 15 分钟。` }
  }
  // 因果/时空兜底：车不在身边却要骑走 / 电太低还骑远（与看面同源，动作连续性里再保一份）
  if (isGo && String(a.by || '') === 'ebike') {
    if (f.bikeAway) return { deny: true, ruleId: 'AC4', reason: '【动作连续性 AC4】车不在你身边，别发 by=ebike；先取车或改走路/公交。' }
    // 2026-12-20 master 定：送外卖的 20% 底线在 guard.mjs 的取车闸里按趟算；这里是通用骑走，
    // 只有低到 8% 以下（基本骑不动）才硬拦，别拿 20% 把 21% 也卡死。
    if (f.battery != null && f.battery < 8) return { deny: true, ruleId: 'AC5', reason: `【动作连续性 AC5】现在电只有 ${f.battery}%，骑不动了；先充电或改走路。` }
  }
  // 已知阻塞（2026-12-20）：最近 30 分钟内同一动作被「满员 / 人手够了 / 打烊」挡过 → 别再撞
  const lf = f.lastFail
  if (lf && lf.at && now - lf.at <= 30 * 60_000 && /满员|人手够了|打烊/.test(lf.err)) {
    const wantSig = `${isGo ? 'world_go' : 'world_do'}|${JSON.stringify(isGo ? { place, by: String(a.by || '') } : { id })}`
    if (lf.sig === wantSig || (isDo && id === 'work' && lf.sig.startsWith('world_do|{"id":"work"'))) {
      const m = lf.err.match(/最早\s*(\d{1,2}:\d{2})/)
      return { deny: true, ruleId: 'AC6', reason: `【动作连续性 AC6·已知阻塞】刚才这个动作被拒过（${lf.err.slice(0, 60)}）${m ? `；最早 ${m[1]} 再试` : '；换地方或等一下'}。` }
    }
  }
  // AC6 已知阻塞：30 分钟内同一动作吃过「满员/人手够了/打烊」，别再原样撞
  if (f.lastFail && f.lastFail.at && now - f.lastFail.at <= 30 * 60_000 && /满员|人手够了|打烊/.test(f.lastFail.err || '')) {
    const sig = isGo ? `world_go ${place}` : isDo ? `world_do ${id}` : `${t} ${id || place}`
    const lf = String(f.lastFail.sig || '')
    const same = (lf && (lf.includes(place) && isGo || lf.includes(id) && isDo)) || (!lf && /^(world_go|world_do)$/.test(t))
    if (same) return { deny: true, ruleId: 'AC6', reason: `【动作连续性 AC6】30 分钟内这条刚被拒过（${f.lastFail.err.slice(0, 40)}…）——先换地点/等下班或换路，别原样再撞。` }
  }
  return { deny: false }
}

function normPlace(x) {
  return String(x || '').trim().toLowerCase();
}

export function ruleHits(rule, { tool, args, facts }) {
  const w = rule.when || {};
  const t = String(tool || '')
  const act = String((args || {}).action || '')
  const wt = String(w.tool || '')
  const toolOk = !wt || wt === t
    || (wt === 'world_go' && t === 'yuyu' && act === 'go')
    || (wt === 'world_do' && t === 'yuyu' && act === 'do')
    || (wt === 'yuyu' && (t === 'world_go' || t === 'world_do'))
  if (!toolOk) return false
  if (w.action && act !== w.action) return false
  if (w.place) { /* 精确地点 */ }
  const place = normPlace((args || {}).place || '');
  if (w.place && place !== normPlace(w.place)) return false;
  if (Array.isArray(w.placeIn) && w.placeIn.length && !w.placeIn.map(normPlace).includes(place)) return false;
  if (w.by && String((args || {}).by || '') !== w.by) return false;
  if (w.batteryBelow != null) {
    if (facts.battery == null || !(facts.battery < Number(w.batteryBelow))) return false;
  }
  if (w.charging != null && Boolean(facts.charging) !== Boolean(w.charging)) return false;
  if (w.bikeAway != null && Boolean(facts.bikeAway) !== Boolean(w.bikeAway)) return false;
  return true;
}

export function loadFaceRules(file = RULES_FILE) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(j) && j.length) return j;
  } catch { /* 用默认 */ }
  return DEFAULT_RULES;
}

export function evaluateFace({ tool, args, facts, rules, now = Date.now() } = {}) {
  const f = facts || readFacts();
  const rs = rules || loadFaceRules();
  let t = String(tool || '');
  const a0 = args || {};
  // 规则里的 tool 写原工具名（world_go/world_do）；另给规则一个 action=go/do 方便写
  const a = { ...a0, action: t === 'world_go' ? 'go' : t === 'world_do' ? 'do' : a0.action };
  for (const r of rs) {
    if (!r || r.enabled === false) continue;
    if (ruleHits(r, { tool: t, args: a, facts: f })) {
      return { deny: true, ruleId: r.id || 'face', reason: `【看面闸 ${r.id || ''}】${r.message || r.title || '这一面没过'}` };
    }
  }
  return { deny: false };
}

// CLI：node face-gate.mjs yuyu '{"action":"go","place":"canteen"}'
if (process.argv[1] && path.resolve(process.argv[1]).endsWith('face-gate.mjs')) {
  const [tool, argJson] = process.argv.slice(2);
  let args = {};
  try { args = JSON.parse(argJson || '{}'); } catch {}
  console.log(JSON.stringify(evaluateFace({ tool, args }), null, 2));
}
