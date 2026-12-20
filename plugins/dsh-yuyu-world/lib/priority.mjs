// 指令优先级（2026-12-12 master 定）
// 根因：master 说「去打工」，插件闸回「先去看贴单店」，咱就顺着闸去算外卖、算电量，
// 把正事拖偏了。闸是建议，master 的话是指令——这个优先级必须由代码保证，不能靠记性。
//
// 规则：桥（wake.manualTasks）或轨道（wake.track）里有 master 明确交代的动作时，
// 对应的闸一律让路（放行），闸只负责它自己没被点名的那种情况。

const WORK_PAT = /打工|上工|零工|work/i

/** master 有没有明确让干这件事（打工类）。 */
export function masterWantsWork(manualTasks = [], track = []) {
  const hit = (x) => x && !x.done && !x.expired && WORK_PAT.test(String(x.text || x.do || x.id || ''))
  return (Array.isArray(manualTasks) && manualTasks.some(hit)) || (Array.isArray(track) && track.some(hit))
}

/** 上工闸要不要让路：master 点过名就不拦。 */
export function workGateYields({ manualTasks = [], track = [] } = {}) {
  // 2026-12-19 收窄：轨道里写「打工」只是预排，不等于 master 当场点名；只有桥里 master 交代的待办才让路
  if (masterWantsWork(manualTasks, [])) return { yield: true, why: 'master 明确让去打工，闸让路' }
  return { yield: false, why: '' }
}
