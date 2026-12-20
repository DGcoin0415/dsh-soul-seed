// 2026-12-14 修（拿现实常识套游戏，master 抓第二次了）：
// 事故：08:52 咱看到 world_now 的「嘴里起了个泡」，顺口说「上火」。
// master 纠：游戏内是「营养不均衡」——这条 2026-12-03 就定过，咱又忘了。
// 根子：身体那行是游戏文本，咱拿现实医学经验去解释，规则里明明写着「游戏按游戏记，别跟现实知识混」。
//
// 所以把「身体文本 → 游戏内原因 + 该怎么补」做成纯函数，命令层只许调它，selftest 逐条钉死。
// 口径全部来自说明书 body 节，不是现实常识：
//   · 连着好几顿没吃到蔬菜水果，或者没吃到肉蛋鱼豆奶 → 身体会不舒服，写在身体那一行，吃上一顿就好（按顿算）
//   · 冷着（体感冷/非常冷/冻死了）待久了 → 先打喷嚏，再冷下去就感冒
//   · 吃撑了还接着吃 → 肠胃不舒服
//   · 累到见底还撑着不睡 → 累病
//   · 轻的在家暖和、不饿地歇着能好；中重的要吃药（药房），睡着好得更快

const RULES = [
  {
    re: /嘴里起了个泡|嘴里起泡|起泡/,
    cause: '缺肉（营养不均衡）',
    fix: '多吃肉：时不时吃点肉防起泡（2026-11-28 master 定）。吃上一顿就好，不用吃药',
    src: 'master/2026-11-28',
  },
  {
    re: /打喷嚏|喷嚏/,
    cause: '冷着了（着凉前兆）',
    fix: '回暖和的地方、加衣服；再冷下去会感冒',
    src: 'guide/body',
  },
  {
    re: /感冒/,
    cause: '着凉',
    fix: '轻的：在家（或酒店房间）暖和、不饿地歇着就能好，睡着好得快；中重的：吃药（药房，一次管 12 小时）',
    src: 'guide/body',
  },
  {
    re: /肠胃不适|肠胃不舒服|拉肚子/,
    cause: '吃撑了还接着吃',
    fix: '别再吃，歇着；有肠胃药就吃（eat-gut-med）',
    src: 'guide/body',
  },
  {
    re: /累病|病了.*累|撑.*病/,
    cause: '累到见底还撑着不睡',
    fix: '去睡，别硬撑；睡着好得快',
    src: 'guide/body',
  },
]

// 说明：这是游戏口径，不是医学建议。现实里嘴里起泡另有原因，别往这儿套。
export function explainBody(text) {
  const s = String(text || '')
  for (const r of RULES) {
    if (r.re.test(s)) return { cause: r.cause, fix: r.fix, src: r.src, matched: r.re.source }
  }
  return null
}

// 身体那行有没有异常（用来决定要不要在会话里提一句）
export function bodyHasIssue(text) {
  return explainBody(text) !== null
}
