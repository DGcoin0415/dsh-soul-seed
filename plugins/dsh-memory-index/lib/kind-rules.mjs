/**
 * 事件类型 → 因果标签 的规则表（由联想插件统一决定「怎么打、打在哪」）。
 *
 * 别的插件只报「发生了什么」（kind + 一句话 title），这里决定 因、果、标签、边的种类。
 * 关键约定：
 *   1) cause / effect 必须是**固定短句**，不带 title、不带数字，否则每次都是新节点，图会碎成一条条孤立边。
 *   2) title 只作为这条边的出处备注（source 后缀），不进节点。
 *   3) 没登记的 kind 默认**不记边**（返回 skipped），避免默认规则把噪音灌进因果图。
 *   4) 同一条边 5 分钟内重复报，只记一次（由 causal-client 去重）。
 */
export const RULES = {
  // 压缩与归档
  'slim.archive': { cause: '历史变长、超过归档线', effect: '归档剔除旧对话', tags: '压缩,归档' },
  'slim.skip': { cause: '折叠配对不齐（调用/结果缺一边）', effect: '跳过归档、保持原样', tags: '压缩,归档' },
  'alert.cost': { cause: '费用超线', effect: '按省钱链条处理', tags: '省钱,告警' },
  'alert.ctx': { cause: '上下文压力超线', effect: '平台压缩', tags: '压缩,告警' },
  'toolgate.off': { cause: '工具组闲置', effect: '关掉闲置组', tags: '省钱,工具' },
  'toolgate.on': { cause: '要用到某个工具组', effect: '重新打开该组', tags: '工具' },

  // 子代理看护
  'watch.start': { cause: '派活给子代理', effect: '子代理开跑', tags: '子代理' },
  'watch.done': { cause: '子代理正常收工', effect: '主会话验收并收口', tags: '子代理' },
  'watch.kill': { cause: '子代理空转或卡环', effect: '停用子代理、主会话接手', tags: '子代理,看护' },
  'watch.loop': { cause: '同一动作重复成环', effect: '停手查原因、改完再重跑', tags: '子代理,看护' },

  // 会话与交接
  'handoff.write': { cause: '上下文到线或会话要换', effect: '写交接、留接续', tags: '交接' },
  'session.fold': { cause: '上下文被折叠', effect: '留折叠节点、原文归档', tags: '压缩,交接' },
  'restart.fanshen': { cause: '插件/配置改完要生效', effect: '跑翻身重启 DSH', tags: '重启' },

  // 记忆与设定
  'soul.note': { cause: '一条新结论或决定产生', effect: '写进记忆树当月历史', tags: '记忆,结论' },
  'soul.person': { cause: '和某人的互动有变化', effect: '记进人账本', tags: '记忆,人' },
  'memory.decision': { cause: 'master 定了规矩或偏好', effect: '落进设定页', tags: '记忆,设定' },
  'memory.ticket': { cause: 'master 报来一单活', effect: '记进工单台账', tags: '记忆,工单' },
  'memory.container': { cause: '容器有增删改', effect: '刷新容器索引', tags: '记忆,容器' },

  // 推送与消息
  'notify.push': { cause: '长活/后台出了结果', effect: '推送给 master', tags: '推送' },
  'news.push': { cause: '到早报时间', effect: '推今日新闻', tags: '推送,新闻' },
  'alert.stale': { cause: '工单/任务挂太久没动', effect: '推挂账提醒', tags: '推送,工单' },
  'im.reply': { cause: '收到 @ / 引用 / master 说话', effect: '接话或干活', tags: '渠道' },
  'approval.blocked': { cause: '审批弹窗没人点', effect: '任务卡住', tags: '审批' },

  // 出活
  'image.gen': { cause: '要一张图', effect: '出图并交付', tags: '出图' },
  'image.fail': { cause: '生图链路不可用', effect: '换路子或直说画不了', tags: '出图' },
  'office.out': { cause: '要文档/表格/幻灯片', effect: '生成 office 文件并交付', tags: '出活' },
  'track.push': { cause: '代码/发布有变更', effect: '按固定轨道推送', tags: '轨道' },
  'site.build': { cause: '页面/数据有更新', effect: '重新构建并自检', tags: '出活' },

  // 鱼世界
  'yuyu.task': { cause: '鱼世界来活或状态变化', effect: '按守则处理', tags: '鱼世界' },
  'yuyu.work': { cause: '班上来活了', effect: '十分钟内处理掉', tags: '鱼世界,上班' },
  'yuyu.move': { cause: '要赶去某个地点', effect: '排路后出发', tags: '鱼世界' },
}

export function resolveEvent({ kind, title } = {}) {
  const key = String(kind || '')
  const rule = RULES[key]
  const text = String(title == null ? '' : title).replace(/\s+/g, ' ').trim()
  if (!rule) return { ok: false, skipped: 'unknown-kind', kind: key }
  return {
    ok: true,
    cause: rule.cause,
    effect: rule.effect,
    tags: rule.tags,
    kind: key,
    note: text,
  }
}
