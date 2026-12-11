// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../_shared/silent.mjs'

/**
 * 真数据回放检查：拿一条真会话的日志，喂给修好后的 trim，模拟 DSH 的 turn 校验。
 * 目的：证明「裁剪占位」现在会带合法的 turn/step，不会再让会话变哑。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { installTrim } from './lib/trim.mjs';

const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

function decode(file) {
  const buf = fs.readFileSync(file);
  const offs = [];
  let i = 0;
  while ((i = buf.indexOf(magic, i)) !== -1) { offs.push(i); i += 4; }
  const chunks = [];
  for (let k = 0; k < offs.length; k++) {
    const a = offs[k];
    const b = k + 1 < offs.length ? offs[k + 1] : buf.length;
    try { chunks.push(zlib.zstdDecompressSync(buf.subarray(a, b))); } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/_realcheck.mjs", e) }
  }
  return Buffer.concat(chunks).toString('utf8').split(/\r?\n/).filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

const SURFACE = new Set(['system/message', 'developer/message', 'user/message', 'assistant/message', 'tool/result']);

function derive(ev) {
  const d = ev.data || {};
  if (ev.type === 'system/message') return { role: 'system', content: d.message?.content || [] };
  if (ev.type === 'developer/message') return d.message;
  if (ev.type === 'user/message') return { role: 'user', content: d.content || [] };
  if (ev.type === 'assistant/message') return d.message;
  if (ev.type === 'tool/result') {
    return { role: 'tool', toolCallId: d.toolCallId, content: d.message?.content || [{ type: 'text', text: 'x'.repeat(300) }] };
  }
  return null;
}

const sessionFile = process.argv[2];
const events = decode(sessionFile).filter((e) => SURFACE.has(e.type) || e.type === 'turn/start');

// 造一个跟 DSH 同规矩的假会话
let seqTop = Math.max(0, ...events.map((e) => Number(e.seq) || 0));
const store = new Map(events.map((e) => [e.seq, e]));
const nodes = events.filter((e) => SURFACE.has(e.type)).map((e) => e.seq);
const appended = [];

const session = {
  id: 'replay-session',
  surface: { get nodes() { return nodes.slice(); } },
  eventAt(s) { return store.get(s); },
  deriveEventMessage(ev) { return derive(ev); },
  append(type, data, opts) {
    // 照 DSH 的校验：developer/message 的 data.turn 必须是非负安全整数
    if (type === 'developer/message' && !(Number.isSafeInteger(data?.turn) && data.turn >= 0)) {
      throw new Error('developer/message turn must be a non-negative safe integer');
    }
    const ev = { type, seq: ++seqTop, data };
    store.set(ev.seq, ev);
    appended.push(ev);
    if (opts?.surfaceOp?.op === 'replace') {
      const at = nodes.indexOf(opts.surfaceOp.startSeq);
      const drop = nodes.filter((s) => s >= opts.surfaceOp.startSeq && s <= opts.surfaceOp.endSeq);
      nodes.splice(at, drop.length, ev.seq);
    } else {
      nodes.push(ev.seq);
    }
    return ev;
  },
};

const cfg = {
  mode: 'turns',
  recentTurns: 1,
  maxChars: 0,
  placeholder: true,
  archive: false,
  dryRun: false,
  notify: false,
  keepLastTool: true,
  archiveDir: path.join(process.cwd(), '.replay-check'),
};
const ctx = { logger: { info() {}, warn() {} }, on() {} };
const meter = { contextPressure: () => ({ pct: 80, projectedTokens: 900000, contextWindow: 1048576 }) };

const { trim } = installTrim(ctx, cfg, {
  meter,
  // 真装配里这是 safe-append；这个一次性脚本用同步等价物即可
  appender: { append(s, type, data, opts) { s.append(type, data, opts); return true } },
});
const agent = { session };
const step = events.filter((e) => e.type === 'user/message').length;
let result;
try {
  result = trim(agent, Math.max(1, step));
} catch (error) {
  console.log('trim 抛错：', error?.message);
  process.exit(1);
}

const devs = appended.filter((e) => e.type === 'developer/message');
const allTurnOk = devs.every((e) => Number.isSafeInteger(e.data.turn) && e.data.turn >= 0 && Number.isSafeInteger(e.data.step));
console.log('真会话事件数:', events.length, '· 裁剪结果:', JSON.stringify(result));
console.log('插入的占位消息:', devs.length, '· turn/step 全合法:', allTurnOk, devs.map((d) => `${d.data.turn}/${d.data.step}`).join(' '));
console.log('surface 剩余节点:', nodes.length, '· 每条都能取到消息:', nodes.every((s) => { const ev = store.get(s); return ev && derive(ev) !== null; }));
const pass = devs.length > 0 && allTurnOk && result && result.trimmed !== false;
console.log(pass ? 'PASS' : 'FAIL');
process.exit(pass ? 0 : 1);
