import { execFile } from 'node:child_process'

export function runScriptStep(script, cwd) {
  const parts = String(script).trim().split(/\s+/)
  const bin = parts[0] === 'node' ? process.execPath : parts[0]
  return new Promise((resolve, reject) => {
    execFile(bin, parts.slice(1), { cwd, timeout: 10 * 60_000, windowsHide: true }, (err, stdout, stderr) => {
      const text = `${stdout || ''}${stderr || ''}`.trim()
      if (err) return reject(new Error(text || String(err.message || err)))
      resolve(text || '(无输出)')
    })
  })
}
