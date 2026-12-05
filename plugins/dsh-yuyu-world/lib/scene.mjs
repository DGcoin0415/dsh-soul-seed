/**
 * scene.mjs —— 场景判断（2026-12-05 master 定：按当前场景选规则组注入）
 *
 * 输入 world_now 文本 + 当前时间，输出场景组数组（最多 3 个）。
 * 规则按事件分组（rules.mjs 的 RULE_GROUPS），这里决定「现在该给哪几组」。
 */

const PATTERNS = [
  { group: '钓鱼', re: /钓鱼|挂竿|咬钩|收竿|水边|北堤|堤坝/ },
  { group: '跑单', re: /送单|外卖|手上有单|配送|接单/ },
  { group: '上班', re: /上班|打工|班次|班上来活|在公司/ },
  { group: '低频', re: /交易所|炒股/ },
  { group: '社交', re: /有人跟你说话|好友申请|门铃|约你/ },
  { group: '家', re: /在家|溪云里|家里|床上|沙发/ },
  { group: '吃买', re: /吃饭|吃面|包子|米粉|麻辣烫|超市|买菜/ },
]

/**
 * @param {string} nowText world_now 的文本
 * @param {Date} at 当前时间
 * @returns {string[]} 场景组
 */
export function detectScene(nowText = '', at = new Date()) {
  const t = String(nowText || '')
  const out = []
  for (const p of PATTERNS) {
    if (p.re.test(t)) out.push(p.group)
  }
  const h = at.getHours()
  // 22 点后、或凌晨，补夜间约束（家组：不出门）
  if ((h >= 22 || h < 6) && !out.includes('家')) out.push('家')
  if (!out.length) out.push(h >= 22 || h < 6 ? '家' : '跑单')
  return out.slice(0, 3)
}
