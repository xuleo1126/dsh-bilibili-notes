#!/usr/bin/env node
// One-shot interactive FlowUs OAuth login for the current machine.
// Usage: node scripts/flowus-auth.mjs [--no-open] [--timeout <seconds>]
import { runFlowusLogin, flowusStatePath, DEFAULT_FLOWUS_SERVER_URL } from '../lib/flowus-auth.js'

const args = process.argv.slice(2)
const noOpen = args.includes('--no-open')
const ti = args.indexOf('--timeout')
const timeoutMs = ti >= 0 && args[ti + 1] ? Number(args[ti + 1]) * 1000 : 300000

console.log('FlowUs MCP:', DEFAULT_FLOWUS_SERVER_URL)
console.log('凭据文件:', flowusStatePath())
console.log('正在准备浏览器授权…')
try {
  const r = await runFlowusLogin({
    serverUrl: DEFAULT_FLOWUS_SERVER_URL,
    openBrowser: !noOpen,
    timeoutMs,
    log: (m) => console.error('[flowus]', m),
    onAuthorizationUrl: (url) => { console.log('AUTH_URL=' + url); console.log('请在浏览器中打开以上链接并确认授权（若未自动弹出）。') },
  })
  console.log('AUTHORIZED=true')
  console.log('expiresAt=' + (r.status.expiresAt || 'unknown') + ' scope=' + (r.status.scope || ''))
} catch (e) {
  console.error('AUTHORIZATION_FAILED: ' + String(e?.message || e))
  process.exitCode = 1
}
