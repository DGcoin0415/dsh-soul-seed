// 自测：dsh-no-local-wait 的判据（不启动 DSH，纯函数）
// 要证的：长 Start-Sleep 被拦；短等待、普通命令、非 shell 工具放行。
import assert from 'node:assert'
import { checkWait, longestWaitSeconds } from './index.js'

let pass = 0
const ok = (name, cond) => { assert.ok(cond, name); pass += 1; console.log('  ok', name) }

// 1. 认得各种写法
ok('Start-Sleep -Seconds 960 = 960', longestWaitSeconds('Start-Sleep -Seconds 960; Get-Date') === 960)
ok('Start-Sleep 300 = 300', longestWaitSeconds('Start-Sleep 300') === 300)
ok('sleep 120 = 120', longestWaitSeconds('sleep 120 && echo ok') === 120)
ok('没有等待 = 0', longestWaitSeconds('Get-ChildItem') === 0)

// 2. 长等待被拦
ok('960 秒被拦', Boolean(checkWait('pwsh', { command: 'Start-Sleep -Seconds 960' })))
ok('300 秒被拦', Boolean(checkWait('bash', { command: 'sleep 300' })))
ok('理由里带正确做法', /定时|通知/.test(checkWait('pwsh', { command: 'Start-Sleep -Seconds 600' }) || ''))

// 3. 该放行的
ok('10 秒放行', !checkWait('pwsh', { command: 'Start-Sleep -Seconds 10' }))
ok('普通命令放行', !checkWait('pwsh', { command: 'node selftest.mjs' }))
ok('非 shell 工具放行', !checkWait('read', { command: 'Start-Sleep -Seconds 900' }))
ok('没有参数放行', !checkWait('pwsh', undefined))

// 4. 阈值可调
ok('阈值 600 时 300 秒放行', !checkWait('pwsh', { command: 'sleep 300' }, 600))

console.log(`\n自测通过 ${pass} 条`)
