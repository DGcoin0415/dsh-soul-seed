// 连续性闸（2026-12-19 master 定）
// 三类：①说话前后对得上（自相矛盾）②时空连续性（说的时间/地点 vs 现场事实）③因果连续性（同一原因推出相反结果）
// 纯函数，不读盘；facts 由调用方给：{ now:'HH:MM', place:'家', recentPlaces:['红汤记'] }
const clamp = (t) => String(t || '').replace(/[：:]/g, ':').trim();

export function toMinutes(hhmm) {
  const m = clamp(hhmm).match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  return (+m[1]) * 60 + (+m[2]);
}

/** 抽出简单命题：主语 + 是/不是 + 宾语；以及 主语+在/不在+地点 */
export function extractProps(text) {
  const out = [];
  for (const s of String(text || '').split(/[。！？；\n]/)) {
    const t = s.trim();
    if (!t) continue;
    let m = t.match(/^(.{1,12}?)(不在|不是|并非|没有|没在|没)(.{1,20})$/);
    if (m) { out.push({ s: m[1].trim(), o: m[3].trim().replace(/[了吧呢啊]$/, ''), neg: true }); continue; }
    m = t.match(/^(.{1,12}?)(是|在|到了|位于)(.{1,20})$/);
    if (m) { out.push({ s: m[1].trim(), o: m[3].trim().replace(/[了吧呢啊]$/, ''), neg: false }); }
  }
  return out;
}

/** ① 前后对得上：同一命题既肯定又否定 → 矛盾 */
export function checkSelfConsistency(text) {
  const props = extractProps(text);
  const issues = [];
  for (let i = 0; i < props.length; i++) {
    for (let j = i + 1; j < props.length; j++) {
      const a = props[i], b = props[j];
      if (a.s === b.s && a.o === b.o && a.neg !== b.neg) {
        issues.push({ kind: '自相矛盾', level: 'P1', reason: `同一句里既说「${a.s}${a.neg ? '不' : ''}${a.o}」又说「${b.s}${b.neg ? '不' : ''}${b.o}」` });
      }
    }
  }
  return issues;
}

/** ② 时空连续性：文里说的时间/地点要对得上现场事实 */
export function checkSpacetime(text, facts = {}) {
  const issues = [];
  const t = String(text || '');
  const fm = t.match(/(?:现在|这会儿|已经|刚到|还在)\s*(\d{1,2})[:：](\d{2})/);
  if (fm && facts.now) {
    const said = (+fm[1]) * 60 + (+fm[2]);
    const real = toMinutes(facts.now);
    if (real != null && Math.abs(said - real) > 15) {
      issues.push({ kind: '时间对不上', level: 'P1', reason: `说的时间 ${fm[1]}:${fm[2]} 跟现场 ${facts.now} 差超过 15 分钟` });
    }
  }
  if (facts.place) {
    const re = /(?:咱|我|人)?(?:在|到了|位于)([\u4e00-\u9fffA-Za-z0-9·]{2,12})/g;
    const known = new Set([facts.place, ...(facts.recentPlaces || [])]);
    let m;
    while ((m = re.exec(t))) {
      let p = m[1];
      if (/^(说|看|想|写|做|干|上班|工作|路|这|那|哪|的|家|家[里中])$/.test(p)) continue;
      if (!/(店|馆|站|里|吧|铺|市场|公司|学校|食堂|区|园|楼|厅|舍|超市|村|镇|市)$/.test(p)) continue;
      if (known.has(p)) continue;
      issues.push({ kind: '地点对不上', level: 'P1', reason: `说的地点「${p}」跟现场「${facts.place}」对不上` });
      break;
    }
  }
  return issues;
}

/** ③ 因果连续性：同一原因推出相反结果，或原因被否定了还在用 */
export function checkCausality(text) {
  const t = String(text || '');
  const links = [];
  for (const s of t.split(/[。！？；\n]/)) {
    let m = s.match(/因为(.{1,30}?)[，,]\s*(?:所以)?(.{1,30})$/);
    if (m) links.push({ cause: m[1].trim(), effect: m[2].trim() });
    else if ((m = s.match(/^(.{1,30}?)(?:是因为|导致|所以)(.{1,30})$/))) links.push({ cause: m[1].trim(), effect: m[2].trim() });
  }
  const issues = [];
  const isNeg = (x) => /^(不|没|未|别)/.test(x);
  for (const a of links) {
    const aEffNeg = isNeg(a.effect);
    const aEff = a.effect.replace(/^(不|没|未|别)/, '');
    for (const b of links) {
      if (a === b) continue;
      const bEffNeg = isNeg(b.effect);
      const bEff = b.effect.replace(/^(不|没|未|别)/, '');
      const sameCause = a.cause === b.cause || a.cause.includes(b.cause) || b.cause.includes(a.cause);
      if (sameCause && aEff === bEff && aEffNeg !== bEffNeg) {
        issues.push({ kind: '因果对不上', level: 'P1', reason: `同一个原因「${a.cause}」既推出「${a.effect}」又推出「${b.effect}」` });
      }
    }
  }
  return issues;
}

// ④ 事件连续性（2026-12-19 master 补）：说出来的「已经发生的事」要对得上现场；同一件事不能既说做了又说没做
const PLACE_EVENT = /(?:已经|刚|刚刚|刚才)?(?:回到了?|到了?)([\u4e00-\u9fffA-Za-z0-9·]{1,12})/
const DONE_VERBS = ['到', '去', '吃', '洗', '睡', '上班', '上工', '充电', '浇', '搬', '捡']
export function checkEvent(text, facts = {}) {
  const issues = []
  const t = String(text || '')
  for (const seg of t.split(/[。！？；\n]/)) {
    for (const s of seg ? seg.split(/[，,]/) : []) {
      const m = s.match(/^(.*?)((?:已经|刚|刚刚|刚才)(?:回到了?|到了?))([\u4e00-\u9fffA-Za-z0-9·]{0,12})$/)
      if (m && facts.place) {
        const where = (m[3] || '').replace(/[了吧呢啊啦]$/, '')
        const ok = where ? facts.place.includes(where) || where.includes(facts.place) || new RegExp(where).test(facts.place) : facts.place.includes('家')
        const okFallback = where || /家/.test(t) ? (where ? ok : facts.place.includes('家')) : ok
        if (!okFallback) issues.push({ kind: '事件对不上', level: 'P1', reason: `说已经到「${where || '家'}」，现场在「${facts.place}」` })
      }
    }
  }
  for (const v of DONE_VERBS) {
    const done = new RegExp(`(?:已经|刚|刚刚)?${v}了`).test(t) || new RegExp(`正在${v}`).test(t)
    const notDone = new RegExp(`(?:还没|没有|没|未|别)${v}`).test(t)
    if (done && notDone) issues.push({ kind: '事件自相矛盾', level: 'P1', reason: `同一件事「${v}」既说做了又说没做` })
  }
  // 动作没确认：最近 5 分钟刚有动作失败/被拒，回话却说「到了/送到了/接单了/上工了/吃上了」→ 对不上
  if (facts.lastFailAt && Date.now() - Number(facts.lastFailAt) <= 5 * 60_000) {
    if (isOutcomeClaim(t)) {
      issues.push({ kind: '动作没确认', level: 'P1', reason: `最近一次动作刚失败/被拒（${String(facts.lastFailErr || '').slice(0, 50)}），别说已经办成` })
    }
  }
  return issues
}

// 2026-12-20 概念化：不是只认「到了/送到了/接单了」那几句——
// 认的是「把结果说成已经发生」：动作 + 完成/到位补语（了/到/上/完/好/成），并排除否定（还没到）、
// 未然/打算（要去送、准备上工）、疑问（到了吗）和引号里的话。
const OUTCOME_VERB = '到|送|接|上|吃|拿|买|领|取|办|做|成|得|坐|停|进|回|到账|交付|签收'
const OUTCOME_RESULT = '了|到|上|完|好|成|齐|妥'
const OUTCOME_CLAIM_RE = new RegExp(`(?:${OUTCOME_VERB})${'|'}(?:${OUTCOME_RESULT})`)
const OUTCOME_RE = new RegExp(`(?:${OUTCOME_VERB})(?:${OUTCOME_RESULT})`)
function isOutcomeClaim(text) {
  let s = String(text || '')
  s = s.replace(/[「『“"][^」』”"]{2,80}[」』”"]/g, '')
  s = s.replace(/[^。！？\n]*(?:吗|呢|么|\?|？)[。！？\n]?/g, '')
  if (/(还没|尚未|没有|没|未|准备|打算|要去|要送|要接|要去上|快|马上|等下|等会儿|一会儿|想)[^。！？；\n]{0,4}/.test(s)) return false
  return OUTCOME_RE.test(s)
}

/** 总闸：四样一起查 */
export function checkContinuity(text, facts = {}) {
  const issues = [
    ...checkSelfConsistency(text),
    ...checkSpacetime(text, facts),
    ...checkCausality(text),
    ...checkEvent(text, facts),
  ];
  return { ok: issues.length === 0, issues };
}
