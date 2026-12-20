/**
 * 提醒统一出口（鱼世界入口）
 *
 * 实现已挪到公共库 `im/shared/lib/remind.mjs`，别的插件直接 import 那份：
 *   import { remind, PRI, compactNews } from '<...>/shared/lib/remind.mjs'
 *
 * 这里只做转发，保证只有一份实现（2026-12-13 master 定：别每个插件各写一套）。
 */
export * from '../../../im/shared/lib/remind.mjs'
export { default } from '../../../im/shared/lib/remind.mjs'
