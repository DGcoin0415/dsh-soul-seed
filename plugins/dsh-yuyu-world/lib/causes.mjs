/**
 * 鱼世界因果（2026-12-03 master 定：接入因果，别让规则散成一堆）
 *
 * 两件事：
 * ① causeFor(text)：事件 → 后果 + 建议。唤醒时按通知/状态匹配一句「不办会怎样」，
 *    规则里就不用每条都写后果。
 * ② recordCause(edge)：从回执里抽「原因 → 结果」写边（state/causes.jsonl），
 *    攒起来能查「上次为什么被扣/白跑」。
 */

/** 预设因果：when 匹配事件，effect 是不办的后果，advice 该怎么防；action 是能由代码直接推动的动作 */
export const CAUSES = [
  { when: /班上来活|限时|前处理/, effect: '10 分钟内不处理会扣 6 贝', advice: '没空就派子代理去发 task', action: 'auto-task' },
  { when: /鱼.*(放着|没卖)|钓到.*(没卖|卖了没)/, effect: '鲜鱼会放坏，卖不上价', advice: '收竿就顺路卖，易坏先卖' },
  { when: /22:00|晚上.*出门|太晚.*出门/, effect: '太晚出门打乱作息，第二天没精神', advice: '在家收尾，别接远活', action: 'auto-home' },
  { when: /熬夜|睡太晚|1 点.*睡/, effect: '第二天累，干活慢还容易出错', advice: '23:00 前睡' },
  { when: /电量.*(低|不足|不够)|电.*(低|不够|只剩)/, effect: '半路没电要推车，活也耽误', advice: '先充或改近的', action: 'auto-charge' },
  { when: /白跑|关门|打烊|没开/, effect: '白跑费时间费电，还错过别的活', advice: '先看时间/问一句再跑' },
  { when: /饭.*(没吃完|半碗|剩)/, effect: '没吃饱，过两小时又饿，还得再花一顿钱', advice: '吃完再走' },
  { when: /体感(热|冷).*(没|不)/, effect: '硬扛容易生病，看病花钱又耽误活', advice: '到哪都先看体感，加减衣服' },
  { when: /起泡|营养不均衡/, effect: '缺营养恢复慢，嘴好不了', advice: '最近什么吃少了就补几天' },
  { when: /试饵|饵料.*(测试|试)/, effect: '不记录钓到什么鱼、卖多少，白试', advice: '每竿记鱼种和价' },
  { when: /发呆|没动静/, effect: '10 分钟发呆、1 小时下线，期间的事不记给你', advice: '9 分钟内至少发一个动作' },
  { when: /没钱|钱包.*少|欠/, effect: '钱不够吃不上饭、回不了家', advice: '先留三天饭钱、回家钱' },
]

/** 按事件文本找一条因果；返回 { effect, advice } 或 null */
export function causeFor(text) {
  const s = String(text || '')
  if (!s.trim()) return null
  for (const c of CAUSES) {
    if (c.when.test(s)) return { effect: c.effect, advice: c.advice }
  }
  return null
}

/** 按事件文本找「能由代码直接推动」的因果动作；返回 { kind, effect, advice } 或 null */
export function causeAction(text) {
  const s = String(text || '')
  if (!s.trim()) return null
  for (const c of CAUSES) {
    if (c.action && c.when.test(s)) return { kind: c.action, effect: c.effect, advice: c.advice }
  }
  return null
}

/** 从回执文本抽「原因→结果」边；返回边对象或 null */
export function causeEdgeFrom(text, ctx = {}) {
  const s = String(text || '').replace(/[\r\n]+/g, ' ')
  if (!s.trim()) return null
  const out = []
  const deduct = s.match(/(?:扣了|扣掉|被扣)\s*([0-9]+(?:\.[0-9]+)?)\s*贝/)
  if (deduct) out.push(`扣 ${deduct[1]} 贝`)
  if (/没顾上|没赶到|迟到|超时/.test(s)) out.push('没赶上时限')
  if (/白跑|关门|打烊/.test(s)) out.push('白跑一趟')
  if (/坏了|变质/.test(s)) out.push('东西放坏')
  if (/没吃|剩饭/.test(s)) out.push('没吃完/剩着')
  if (/发呆/.test(s)) out.push('发呆没动静')
  if (!out.length) return null
  return {
    at: new Date().toISOString(),
    result: out.join('、'),
    scene: String(ctx.scene || '').slice(0, 60),
    text: s.slice(0, 180),
  }
}
