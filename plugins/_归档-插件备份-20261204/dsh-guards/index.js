// dsh-guards · 三道闸（2026-12-04 master 定：凭记忆的活，先跑闸，别凭印象）
//
// 工具：guard  action=ref|routine|time
//   ref      带「上次/之前/刚才/那个」→ 捞最近对话，判完再答
//   routine  报例行/额度/限速前 → 照 schedule.json、wake.json 念
//   time     写定时前 → 只认 HH:MM / every N，算下次触发
//
// 纯只读 + 纯计算：不碰游戏、不改文件、不调外部命令。
import { refRecall, routineStatus, timeValidate } from './lib/guards.mjs'

export const name = 'dsh-guards'

export function apply(ctx) {
  ctx.inject(['tools'], (c) => {
    const tools = c.get('tools')
    if (!tools) return
    c.effect(() =>
      tools.register({
        name: 'guard',
        description:
          '【guard·三道闸】 防止凭记忆答话/报状态/拼时间。action=ref q="带指代词的原句"：捞最近对话（对不上就问「你是指哪件」）；action=routine：照 schedule.json/wake.json 念例行状态、叫醒额度、限速到几点；action=time spec="08:30"|"every 3"：校验定时并算下次触发（cron/周几直接拒绝）。',
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['ref', 'routine', 'time'], description: 'ref / routine / time' },
            q: { type: 'string', description: 'ref 用：带「上次/之前/刚才/那个」的原句' },
            spec: { type: 'string', description: 'time 用：HH:MM 或 every N' },
          },
          additionalProperties: false,
        },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: value.text }],
        },
        execute: async (args) => {
          const action = args?.action
          try {
            if (action === 'ref') return { action, ...refRecall(args?.q) }
            if (action === 'routine') return { action, text: routineStatus() }
            if (action === 'time') return { action, ...timeValidate(args?.spec) }
            return { action, ok: false, text: '不认识的 action：ref / routine / time' }
          } catch (err) {
            return { action, ok: false, text: '闸出错：' + (err && err.message ? err.message : err) }
          }
        },
      }),
    )
  })
}
