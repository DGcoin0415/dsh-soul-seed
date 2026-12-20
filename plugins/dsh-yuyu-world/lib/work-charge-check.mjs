/**
 * 打工/充电硬校验（2026-12-20 补，master 要「规则文字变硬校验」）。
 * 判据：电低（<60%）或明确要补电时，才要求「打工地步行 ≤5 分钟内有充电点」；电够、不需补电时，
 * 海边钓鱼顺便打工、送完单顺路打工都放行；接单优先（有单就先跑单，不因打工占掉贴单窗）。
 * 纯函数，不读文件、不联网，输入是一份事实对象：
 *   { battery: 0-100, needCharge?: boolean, nearChargeMinutes?: number|null, hasOrder?: boolean, source?: 'beach'|'onway'|'normal' }
 * 返回 { ok, why }；ok=false 时 why 直接进拦截提示/新闻。
 */
export const WORK_CHARGE_MIN_BATTERY = 60
export const NEAR_CHARGE_MAX_WALK_MIN = 5

export function checkWorkCharge(fact = {}) {
  const battery = Number(fact.battery)
  const needCharge = fact.needCharge === true
  const near = fact.nearChargeMinutes == null ? null : Number(fact.nearChargeMinutes)
  // 有单先跑单：贴单窗优先，打工只能等单跑完
  if (fact.hasOrder === true) {
    return { ok: false, why: '手上还有单没送完——先跑单，送完再谈上工' }
  }
  const mustCharge = (Number.isFinite(battery) && battery < WORK_CHARGE_MIN_BATTERY) || needCharge
  if (!mustCharge) {
    return { ok: true, why: '电够/不用补电——顺路打个工没问题（送完单顺路、海边钓鱼顺便都行）' }
  }
  if (!Number.isFinite(near)) {
    return { ok: false, why: '电低要补电，但不知道这个工作点附近有没有充电点——先 world_find 查清充电点，别把电搭进去' }
  }
  if (near <= NEAR_CHARGE_MAX_WALK_MIN) {
    return { ok: true, why: `电低要补电，但工作点步行 ${near} 分钟内就有充电点——车停那儿充着，人上班` }
  }
  return { ok: false, why: `电低要补电，可最近的充电点走路要 ${near} 分钟（>${NEAR_CHARGE_MAX_WALK_MIN}）——别在这儿上班，先把车充上` }
}
