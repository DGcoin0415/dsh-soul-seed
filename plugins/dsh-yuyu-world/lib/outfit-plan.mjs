// 出门/在家体感判断 —— 2026-12-04 并入 life.mjs（同类规则归一处，省得看漏）。
// 这个文件只留 re-export 当旧入口，新代码请直接从 life.mjs 拿 parseComfort / outfitPlan。
export { parseComfort, outfitPlan } from './life.mjs'
