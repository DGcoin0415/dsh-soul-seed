// 字符数 → token 数的分档估算（2026-12-02 master 定：先用系数，不背 6MB 词表）
//
// 为什么不背词表：DeepSeek 官方 tokenizer 要 6.2MB 词表 + WASM，插件从 530KB 涨到 6.7MB；
// 而咱要的只是「别裁太早/太晚」，分档系数误差 10% 以内就够。
//
// 系数（每 1 token 约几个字符）从各模型实测区间取中值：
//   中文（CJK）≈ 1.5 字/token
//   拉丁文/ASCII ≈ 4 字/token
//   其它（CJK 标点、emoji、全角符号）≈ 2.5 字/token
//   代码/JSON 类符号密集，按 ASCII 但打折（符号多 token 就多）

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/

/** 一段文字平均「几字一个 token」 */
export function charsPerTokenFor(text) {
  const s = String(text || '')
  if (!s) return 2
  let cjk = 0
  let ascii = 0
  let other = 0
  for (const ch of s) {
    if (CJK.test(ch)) cjk += 1
    else if (ch.codePointAt(0) < 128) ascii += 1
    else other += 1
  }
  const total = cjk + ascii + other
  if (!total) return 2
  const chars = cjk * 1.5 + ascii * 4 + other * 2.5
  return chars / total
}

/** 估算一段文字的 token 数 */
export function estimateTokens(text) {
  const s = String(text || '')
  if (!s) return 0
  const cpt = charsPerTokenFor(s)
  return cpt > 0 ? Math.ceil(s.length / cpt) : 0
}

/** 代码/JSON 这类符号密集的内容，token 密度更高，系数再压一档 */
export function charsPerTokenForTool(text) {
  const base = charsPerTokenFor(text)
  const s = String(text || '')
  if (!s) return base
  let symbols = 0
  for (const ch of s) if ('{}[]()<>;:,."\'`=/\\|&%$#@!?*+-_~^'.includes(ch)) symbols += 1
  const ratio = symbols / s.length
  // 符号占 15% 以上视为代码/JSON：每 token 字符数打个八折
  return ratio > 0.15 ? base * 0.8 : base
}
