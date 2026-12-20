/**
 * 鱼世界 · 工具定义（参数表/动作映射）2026-12-03 从 index.js 拆出
 * 纯常量，逐字保留。
 */
export const ACTION_MAP = {
  now: 'world_now',
  history: 'world_history',
  find: 'world_find',
  profile: 'world_profile',
  go: 'world_go',
  do: 'world_do',
  say: 'world_say',
  friends: 'world_friends',
  feed: 'world_feed',
  update: 'world_update',
  guide: 'world_guide',
}

export const YUYU_PARAMETERS = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ['now', 'history', 'find', 'profile', 'go', 'do', 'say', 'friends', 'feed', 'update', 'guide', 'journal', 'raw', 'owner', 'claim'],
      description:
        'now 看当前状态（在哪/在做什么）；history 看历史动态；find 找地方；profile 看自己资料；' +
        'go 去某地；do 做事；say 说话；friends 看朋友；feed 喂食；update 更新状态；guide 看玩法说明；' +
        'journal 出某一天的行程复盘（args 可填 {date:"昨天"|"前天"|"MM-DD", save:true}，写了 shared/今日行程.md）；' +
        'owner 看谁占着游戏（锁在哪个会话、代码是否落后）；claim 把这个会话设为操作者（master 说「接手」时才用）；' +
        'raw 直接指定 MCP 工具名（配合 tool 参数）。',
    },
    args: {
      type: 'object',
      description: '原样传给对应 MCP 工具的 arguments，例如 {"place":"garden"} 或 {"id":"garden-water"}。',
    },
    tool: {
      type: 'string',
      description: '仅 action=raw 时用：直接指定 MCP 工具名，例如 world_now。',
    },
  },
  required: ['action'],
  additionalProperties: false,
}

export const AUTO_PARAMETERS = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ['list', 'add', 'remove', 'toggle', 'run', 'wake', 'track'],
      description:
        'list 列当前例行和下次触发时间；add 新增；remove 删除；toggle 启停；run 立即手动跑一条（用于验证）；' +
        'wake 看或改「自动唤醒」配置（配合 args）；track 看/拼「可选轨道」（只固定地点，顺序现场拼）。',
    },
    args: {
      type: 'object',
      description:
        'action=wake 用：{enabled, idleMin, gapMin, dayMax, wakeAt, target, kinds}。' +
        'wakeAt 是 ["HH:MM=说的话", ...]，比如 ["12:00=中午了，吃饭"]，给 [] 就是清空；' +
        'target 填会话 id，或填 "self" 表示就是当前这个会话；不填 args 只打印现状。' +
        'action=track 用：{op:"list"|"compose"|"next"|"pick", doneToday:["站id"], from:"eat", kind:"eat"}。',
    },
    id: { type: 'string', description: '例行 id（remove / toggle / run 必填；add 不填则自动生成）。' },
    title: { type: 'string', description: '例行标题，例如「菜地」。' },
    at: { type: 'string', description: '每日时间，格式 "08:30"。' },
    every: { type: 'string', description: '每隔几小时一次，例如 "3"；与 at 二选一。' },
    steps: {
      type: 'array',
      description: '要依次调用的 MCP 工具，例如 [{"tool":"world_go","args":{"place":"garden"}}]。',
      items: {
        type: 'object',
        properties: {
          tool: { type: 'string', description: 'MCP 工具名，例如 world_go。' },
          args: { type: 'object', description: '该工具的 arguments。' },
        },
        required: ['tool'],
        additionalProperties: true,
      },
    },
    enabled: { type: 'boolean', description: 'add / toggle 用：是否启用。' },
  },
  required: ['action'],
  additionalProperties: false,
}
