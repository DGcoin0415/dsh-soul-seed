// 精确 token 计数（2026-12-02 master 定）：用 DeepSeek 官方词表 + @huggingface/tokenizers。
// 词表在 assets/deepseek-v4/（随插件走）；库在 profile 的 node_modules 里，按绝对路径加载。
// 加载失败（库没装、词表丢了、WASM 起不来）一律回退到分档系数估算，绝不让调用方失败。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { estimateTokens } from './tokenEstimate.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ASSET_DIR = path.join(HERE, '..', 'assets', 'deepseek-v4')

function libPath() {
  const home = process.env.USERPROFILE || os.homedir()
  const base = process.env.DSH_PROFILE_DIR || path.join(home, '.dsh', 'profiles', 'desktop')
  return path.join(base, 'node_modules', '@huggingface', 'tokenizers', 'dist', 'tokenizers.mjs')
}

let tokenizer = null
let loadingPromise = null
let lastError = ''

function load() {
  if (loadingPromise) return loadingPromise
  loadingPromise = (async () => {
    try {
      const json = JSON.parse(fs.readFileSync(path.join(ASSET_DIR, 'tokenizer.json'), 'utf8'))
      const cfg = JSON.parse(fs.readFileSync(path.join(ASSET_DIR, 'tokenizer_config.json'), 'utf8'))
      const modUrl = 'file:///' + libPath().replace(/\\/g, '/')
      const mod = await import(modUrl)
      const Tokenizer = mod.Tokenizer || mod.default?.Tokenizer
      if (!Tokenizer) throw new Error('库里找不到 Tokenizer')
      tokenizer = new Tokenizer(json, cfg)
      return tokenizer
    } catch (error) {
      lastError = String(error?.message ?? error)
      return null
    }
  })()
  return loadingPromise
}

/** 同步版：第一次调用会触发异步加载（词表 6 MB，约 400ms）；加载中的那几轮先用分档系数。 */
export function getTokenizer() {
  if (!tokenizer && !loadingPromise) void load()
  return tokenizer
}

/** 插件启动时主动预加载，等第一次真正要用时通常已经就绪。 */
export function preloadTokenizer() {
  return load()
}

/** 精确计数；拿不到 tokenizer 或出错时回退到分档系数。 */
export function countTokens(text) {
  const s = String(text == null ? '' : text)
  if (!s) return 0
  const tk = getTokenizer()
  if (tk) {
    try {
      const enc = tk.encode(s)
      if (enc && Array.isArray(enc.ids)) return enc.ids.length
    } catch { /* 编码失败退回估算 */ }
  }
  return estimateTokens(s)
}

/** 词表是否已就绪（自检/面板用）。 */
export function tokenizerStatus() {
  return { ready: Boolean(tokenizer), error: lastError }
}
