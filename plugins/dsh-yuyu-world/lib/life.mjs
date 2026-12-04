/**
 * 鱼世界 · 生活模块（2026-12-03 master 定：插件按模块拆）
 * 只管生活类判断：穿衣/体感建议、身体信号。纯函数，不碰 DSH 上下文。
 */

/** 从 world_now 文本读体感，给穿衣建议；不需要建议时返回 null。 */
export function clothesAdvice(worldNowText, now) {
  const text = String(worldNowText || '')
  const bodyLine = (text.match(/身体：[^\n]*/) || [''])[0]
  if (!/(体感冷|体感热|体感有点冷|体感有点热|很冷|很热|非常冷|非常热|有点冷|有点热)/.test(bodyLine)) return null
  const atHome = /你在：家/.test(text)
  const bjHour = new Date(now + 8 * 3600e3).getUTCHours()
  if (/冷/.test(bodyLine)) {
    let msg = atHome ? '穿衣巡检：屋里冷了，加件衣服' : '穿衣巡检：外面冷，顺路回家加件厚的'
    if (!atHome && bjHour >= 16 && bjHour <= 20) msg += '；天快黑了越晚越冷，别拖太晚'
    return msg
  }
  if (/热/.test(bodyLine)) return atHome ? '穿衣巡检：屋里热了，脱一层' : '穿衣巡检：外面热，脱一层'
  return null
}

/** 从 world_now 文本读身体不舒服信号（饿/累/生病/起泡/受伤），给一句处理建议；没有就 null。 */
export function bodyAdvice(worldNowText) {
  const bodyLine = (String(worldNowText || '').match(/身体：[^\n]*/) || [''])[0]
  if (!bodyLine) return null
  if (/嘴起泡|起泡/.test(bodyLine)) return '身体提醒：嘴起泡是营养不均衡，最近哪样（肉/菜/水果）吃少了就补几天'
  if (/生病|不舒服|发烧|头疼|胃疼/.test(bodyLine)) return '身体提醒：不舒服，先买药或回家休息，别硬扛'
  if (/受伤|划伤|崴/.test(bodyLine)) return '身体提醒：受伤了，先处理伤口或买药，别继续干重活'
  if (/饿/.test(bodyLine)) return '身体提醒：饿了先找地方吃'
  if (/累|精力差|疲惫/.test(bodyLine)) return '身体提醒：累了先歇或吃口热的，重活放一放'
  return null
}
