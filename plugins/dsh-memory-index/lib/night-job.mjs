/**
 * night-job.mjs —— 夜间管道（2026-12-05 master 定：时效性不重要的活全放半夜，能一起弄就一起弄）
 *
 * 串行跑：
 *   1. 睡醒整理（sleep-consolidate：合并候选/孤岛/时间漂移 + 建关联边）
 *   2. 因果抽取（causal-extract：本地 1.5b 抽「因→果」写 causal.jsonl，0 成本）
 *   3. 记忆评测（memory-eval：关键词 + 语义两档，纯本地 0 成本，留基线）
 *   4. 自动迭代（eval-tune：按评测结果规则微调参，0 token，范围写死）
 *   5. 互动抽取（interact-extract：抽「谁对什么做了什么」，补 interactions.jsonl + 因果边）
 *
 * 一步失败不影响下一步；结果写 night-job.json，当天跑过就不再跑（去重）。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { sleepConsolidate } from './sleep-consolidate.mjs'
import { extractCausal } from './causal-extract.mjs'
import { runMemoryEval } from './memory-eval.mjs'
import { tuneFromEval } from './eval-tune.mjs'
import { extractInteractions } from './interact-extract.mjs'

const INDEX_DIR = process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
const NIGHT_FILE = path.join(INDEX_DIR, 'night-job.json')

export function readNightJob() {
  try {
    return JSON.parse(fs.readFileSync(NIGHT_FILE, 'utf8'))
  } catch {
    return null
  }
}

/** 今天跑过没有（按日期）。 */
export function nightJobDoneToday(now = new Date()) {
  const last = readNightJob()
  return Boolean(last && String(last.at || '').slice(0, 10) === now.toISOString().slice(0, 10))
}

export async function runNightJob(opts = {}) {
  const at = new Date().toISOString()
  const steps = []

  // 1. 睡醒整理（含关联边、时间漂移扫描）
  try {
    const r = await sleepConsolidate({ sample: Number(opts.sample) || 300 })
    steps.push({ name: 'consolidate', ok: Boolean(r.ok), summary: r })
  } catch (e) {
    steps.push({ name: 'consolidate', ok: false, error: String(e?.message || e) })
  }

  // 2. 因果抽取（本地 qwen2.5:1.5b，慢点无所谓）
  try {
    const r = await extractCausal({ limit: Number(opts.causalLimit) || 20 })
    steps.push({ name: 'causal', ok: Boolean(r.ok), summary: r })
  } catch (e) {
    steps.push({ name: 'causal', ok: false, error: String(e?.message || e) })
  }

  // 3. 记忆评测（纯本地 0 成本，每天留一条基线）
  let evalResult = null
  try {
    evalResult = await runMemoryEval({ sample: Number(opts.evalSample) || 60, mode: 'both' })
    steps.push({
      name: 'eval',
      ok: Boolean(evalResult.ok),
      summary: { cases: evalResult.cases, keyword: evalResult.keyword, semantic: evalResult.semantic, error: evalResult.error }
    })
  } catch (e) {
    steps.push({ name: 'eval', ok: false, error: String(e?.message || e) })
  }

  // 4. 自动迭代（规则版，0 token）：按评测结果微调检索参数
  try {
    const r = evalResult && evalResult.ok ? tuneFromEval(evalResult) : { ok: true, changed: false, note: '评测没成，这轮不调' }
    steps.push({ name: 'tune', ok: Boolean(r.ok), summary: r })
  } catch (e) {
    steps.push({ name: 'tune', ok: false, error: String(e?.message || e) })
  }

  // 5. 互动抽取（本地 1.5b，补「谁对什么做了什么」）
  try {
    const r = await extractInteractions({ limit: Number(opts.interactLimit) || 15 })
    steps.push({ name: 'interact', ok: Boolean(r.ok), summary: r })
  } catch (e) {
    steps.push({ name: 'interact', ok: false, error: String(e?.message || e) })
  }

  // 6. 记忆页体检（2026-12-05 master 定：跟夜间管道统一排队，不再自己挂 30 分钟定时器）
  try {
    const p = path.join(os.homedir(), '.dsh', 'plugins', 'dsh-slim-context', 'lib', 'memguard.mjs')
    const mod = await import(pathToFileURL(p).href)
    const shared = path.join(os.homedir(), '.dsh', 'im', 'shared')
    const r = mod.runOnce(shared, {})
    steps.push({
      name: 'memguard',
      ok: true,
      summary: { rotated: (r?.rotated || []).length, big: (r?.big || []).length, errors: (r?.errors || []).length },
    })
  } catch (e) {
    steps.push({ name: 'memguard', ok: false, error: String(e?.message || e) })
  }

  // 7. 心情衰减（同上：跟夜间管道统一排队，mood 那边不再自己挂 04:00 定时器）
  try {
    const p = path.join(os.homedir(), '.dsh', 'plugins', 'dsh-mood', 'lib', 'store.mjs')
    const mod = await import(pathToFileURL(p).href)
    const file = typeof mod.defaultPeopleFile === 'function' ? mod.defaultPeopleFile() : ''
    if (!file) throw new Error('找不到 people.json 路径')
    const d = mod.loadPeople(file)
    mod.decayByTime(d, 0.25)
    mod.savePeople(file, d)
    steps.push({ name: 'mood-decay', ok: true, summary: { file: 'people.json', rate: 0.25 } })
  } catch (e) {
    steps.push({ name: 'mood-decay', ok: false, error: String(e?.message || e) })
  }

  const out = { at, steps }
  try {
    fs.mkdirSync(INDEX_DIR, { recursive: true })
    fs.writeFileSync(NIGHT_FILE, JSON.stringify(out, null, 2), 'utf8')
  } catch {
    // 写不了不影响执行
  }
  return out
}
