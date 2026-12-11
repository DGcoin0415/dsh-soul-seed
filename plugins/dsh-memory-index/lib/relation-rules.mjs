// 关系规则表（2026-12-07 master 定：约定/称呼/时间/承诺/拒绝/偏好/关系/周期/地点/变更/修正 都记成边）
// 纯本地、纯正则，不调模型；抽到就记，抽不到跳过，不硬编。
export const RELATION_RULES = [
  {
    type: '称呼',
    re: /(?:外号|昵称|叫他|叫她|管他叫|管她叫|称呼(?:他|她))[^，。；]{0,4}?[「"“]?([^，。；、\s」"”]{2,10})/,
    make: (m) => ({ effect: `叫「${m[1]}」` }),
  },
  {
    type: '约定',
    re: /(?:约(?:好|定|在)|说好|定在|安排在|以后每[周天月])[^，。；]{0,20}/,
    make: (m) => ({ effect: m[0].slice(0, 60) }),
  },
  {
    type: '承诺',
    re: /(?:我(?:答应|保证|一定|回头|晚点|明天)|交给我|包在我|别忘了|记得)/,
    make: (m) => ({ effect: m[0].slice(0, 60) }),
  },
  {
    type: '拒绝',
    re: /(?:不(?:行|去|要|能|方便|想了)|算了|改天|下次吧|不用了)/,
    make: (m) => ({ effect: m[0].slice(0, 40) }),
  },
  {
    type: '时间',
    re: /(?:今天|明天|后天|大后天|周[一二三四五六日天]|下[周月]|每(?:天|周|星期|月)|生日|纪念日|截止|\d{1,2}月\d{1,2}[日号]|\d{1,2}[点时])/,
    make: (m) => ({ effect: m[0] }),
  },
  {
    type: '偏好',
    re: /(?:喜欢|讨厌|爱吃|不吃|忌口|害怕|受不了|最爱)/,
    make: (m) => ({ effect: m[0] }),
  },
  {
    type: '关系',
    re: /(?:同事|邻居|朋友|同学|室友|房东|老板|客户|亲戚|表哥|表妹|姐姐|弟弟)/,
    make: (m) => ({ effect: m[0] }),
  },
  {
    type: '周期',
    re: /每(?:天|周|星期|月|年)[^，。；]{0,15}/,
    make: (m) => ({ effect: m[0].slice(0, 50) }),
  },
  {
    type: '地点',
    re: /住在([^，。；\s]{2,12})/,
    make: (m) => ({ effect: `${m[1]}` }),
  },
  {
    type: '变更',
    re: /(?:改成|换成|改到|不去了|取消了|延期|推迟)/,
    make: (m) => ({ effect: m[0].slice(0, 40) }),
  },
  {
    type: '修正',
    re: /(?:不对|其实不是|更正|说错了|搞错了|不是这样)/,
    make: (m) => ({ effect: m[0].slice(0, 40) }),
  },
]

// 谁是说话人：行首「甲：」「甲说」「甲问」；没有就留空
export function speakerOf(line) {
  const s = String(line || '')
  const m = s.match(/^\s*[\[【]?[^\]]{0,20}[\]】]?\s*([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_]{0,11})[：:]/) || s.match(/([\u4e00-\u9fa5]{2,8})(?:说|问|答|回(?:道)?)[：:，。]/)
  const name = m ? m[1] : ''
  if (!name || name.length < 2 || /^[0-9]+$/.test(name)) return ''
  if (['任务','消息','系统','群','通知','文件','结果','测试','大家','有人','谁'].includes(name)) return ''
  return name
}

/**
 * 从一条文本里抽关系边。
 * @returns {Array<{cause:string,effect:string,tags:string[],who:string,what:string,place:string}>}
 */
export function extractRelations(text, { source = '' } = {}) {
  const line = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 400)
  if (!line) return []
  // 跳过讨论元话题/插件说明的句子，只留真实生活事实
  if (/约定的事情怎么不会忘|写进插件|怎么才算优化|原始对话|待办填|约定 · 备注|…\[|回执已|\\r\\n/.test(line)) return []
  const out = []
  const who = speakerOf(line)
  for (const rule of RELATION_RULES) {
    const m = line.match(rule.re)
    if (!m) continue
    const got = rule.make(m)
    const effect = String(got.effect || '').trim()
    if (!effect) continue
    // 因：这句话本身（进什么场景/谁说了什么）；果：抽取到的约定/称呼/时间等
    out.push({
      cause: `说了「${line.slice(0, 60)}」`,
      effect,
      tags: ['relation', rule.type],
      who,
      what: line.slice(0, 80),
      place: '',
      source,
    })
    if (out.length >= 3) break
  }
  return out
}
