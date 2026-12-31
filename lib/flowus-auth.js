// Built-in FlowUs OAuth 2.1 (authorization code + PKCE) for the official hosted MCP server.
// No external CLI, no hard-coded tokens. Credentials live outside the workspace in
// ~/.dsh/course-notes/flowus-oauth.json so copying 课程笔记 to another computer never leaks them.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const DEFAULT_FLOWUS_SERVER_URL = 'https://mcp.flowus.cn/message'
export const DEFAULT_CALLBACK_PORT = 42813
export const DEFAULT_CALLBACK_PATH = '/callback'
export const DEFAULT_CLIENT_NAME = 'B站笔记 (DeepSeek Harness)'

export class FlowusAuthError extends Error {
  constructor(message) {
    super(message)
    this.name = 'FlowusAuthError'
    this.code = 'FLOWUS_AUTH_REQUIRED'
  }
}

export function flowusStatePath(env = process.env) {
  const home = env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'course-notes', 'flowus-oauth.json')
}

export function readAuthState(path = flowusStatePath()) {
  try { const j = JSON.parse(readFileSync(path, 'utf8')); return j && typeof j === 'object' ? j : {} } catch { return {} }
}

export function writeAuthState(path, doc) {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, JSON.stringify(doc, null, 2), { encoding: 'utf8', mode: 0o600 })
  renameSync(tmp, path)
  try { chmodSync(path, 0o600) } catch {}
}

const sanitize = (s) => String(s || '').replace(/\s+/g, ' ').replace(/<[^>]*>/g, ' ').trim().slice(0, 300)
const absolute = (u, base) => { try { return new URL(u, base).toString() } catch { return '' } }

function sameValue(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest())
}

export function makePkce() {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

export function describeTokens(tokens) {
  if (!tokens || typeof tokens.access_token !== 'string' || !tokens.access_token) return { authorized: false }
  const expiresAt = Number(tokens.expiresAt) || (Number(tokens.obtainedAt) + Number(tokens.expires_in || 0) * 1000) || 0
  return {
    authorized: true,
    scope: tokens.scope || undefined,
    tokenType: tokens.token_type || undefined,
    expiresAt: expiresAt ? new Date(expiresAt).toISOString() : undefined,
    expired: expiresAt ? expiresAt <= Date.now() : false,
    hasRefreshToken: typeof tokens.refresh_token === 'string' && tokens.refresh_token.length > 0,
  }
}

export class FlowusOAuth {
  constructor({ serverUrl = DEFAULT_FLOWUS_SERVER_URL, statePath = flowusStatePath(), clientName = DEFAULT_CLIENT_NAME, fetchImpl = fetch, log = () => {} } = {}) {
    this.serverUrl = serverUrl
    this.statePath = statePath
    this.clientName = clientName
    this.fetchImpl = fetchImpl
    this.log = log
  }

  read() { return readAuthState(this.statePath) }
  update(fn) {
    const doc = this.read()
    const next = fn(doc) || doc
    writeAuthState(this.statePath, next)
    return next
  }

  status() {
    const doc = this.read()
    const s = describeTokens(doc.tokens)
    return { ...s, serverUrl: this.serverUrl, client: doc.clientInformation?.client_id ? 'registered' : 'none' }
  }

  async discover() {
    const doc = this.read()
    if (doc.discovery && doc.discovery.serverUrl === this.serverUrl && doc.discovery.tokenEndpoint) return doc.discovery
    const u = new URL(this.serverUrl)
    const candidates = [
      `${u.origin}/.well-known/oauth-protected-resource${u.pathname}`,
      `${u.origin}/.well-known/oauth-protected-resource`,
    ]
    let pr = null; let lastErr = ''
    for (const c of candidates) {
      try {
        const r = await this.fetchImpl(c, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) })
        if (!r.ok) { lastErr = `HTTP ${r.status}`; continue }
        pr = await r.json()
        if (pr && Array.isArray(pr.authorization_servers) && pr.authorization_servers[0]) break
      } catch (e) { lastErr = sanitize(e.message) }
    }
    if (!pr || !Array.isArray(pr.authorization_servers) || !pr.authorization_servers[0]) throw new Error('FlowUs MCP 授权元数据发现失败：' + (lastErr || '无有效响应'))
    const issuer = new URL(pr.authorization_servers[0])
    const metaCandidates = [
      `${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname === '/' ? '' : issuer.pathname}`,
      `${issuer.origin}/.well-known/oauth-authorization-server`,
    ]
    let meta = null
    for (const c of metaCandidates) {
      try {
        const r = await this.fetchImpl(c, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) })
        if (!r.ok) { lastErr = `HTTP ${r.status}`; continue }
        meta = await r.json()
        if (meta && meta.token_endpoint && meta.authorization_endpoint) break
      } catch (e) { lastErr = sanitize(e.message) }
    }
    if (!meta || !meta.token_endpoint || !meta.authorization_endpoint) throw new Error('FlowUs MCP 授权服务器元数据发现失败：' + (lastErr || '无有效响应'))
    const discovery = {
      serverUrl: this.serverUrl, resource: pr.resource || this.serverUrl, issuer: meta.issuer || pr.authorization_servers[0],
      authorizationEndpoint: absolute(meta.authorization_endpoint, pr.authorization_servers[0]),
      tokenEndpoint: absolute(meta.token_endpoint, pr.authorization_servers[0]),
      registrationEndpoint: meta.registration_endpoint ? absolute(meta.registration_endpoint, pr.authorization_servers[0]) : '',
      revocationEndpoint: meta.revocation_endpoint ? absolute(meta.revocation_endpoint, pr.authorization_servers[0]) : '',
      scopesSupported: Array.isArray(pr.scopes_supported) ? pr.scopes_supported : (meta.scopes_supported || []),
    }
    this.update((d) => ({ ...d, version: 1, serverUrl: this.serverUrl, discovery }))
    return discovery
  }

  async ensureClient(redirectUrl) {
    const doc = this.read()
    if (doc.clientInformation?.client_id && doc.clientInformation.redirectUrl === redirectUrl) return doc.clientInformation.client
    const discovery = await this.discover()
    if (!discovery.registrationEndpoint) throw new Error('FlowUs 授权服务器未提供客户端注册端点')
    const body = {
      redirect_uris: [redirectUrl], token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
      client_name: this.clientName, software_id: 'dsh-bilibili-notes',
    }
    let res
    try {
      res = await this.fetchImpl(discovery.registrationEndpoint, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) })
    } catch (e) { throw new Error('FlowUs 客户端注册请求失败：' + sanitize(e.message)) }
    const text = await res.text()
    let client
    try { client = JSON.parse(text) } catch { client = null }
    if (!res.ok || !client?.client_id) throw new Error(`FlowUs 客户端注册失败（HTTP ${res.status}）：${sanitize(text)}`)
    this.update((d) => ({ ...d, version: 1, serverUrl: this.serverUrl, clientInformation: { client, redirectUrl, registeredAt: Date.now() } }))
    this.log('flowus: dynamic client registered')
    return client
  }

  async buildAuthorizationUrl({ redirectUrl, state }) {
    const discovery = await this.discover()
    const client = await this.ensureClient(redirectUrl)
    const pkce = makePkce()
    const url = new URL(discovery.authorizationEndpoint)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('client_id', client.client_id)
    url.searchParams.set('redirect_uri', redirectUrl)
    url.searchParams.set('scope', (discovery.scopesSupported?.[0]) || 'all')
    url.searchParams.set('state', state)
    url.searchParams.set('code_challenge', pkce.challenge)
    url.searchParams.set('code_challenge_method', 'S256')
    url.searchParams.set('resource', this.serverUrl)
    this.update((d) => ({ ...d, pending: { state, verifier: pkce.verifier, redirectUrl, createdAt: Date.now() } }))
    return { url: url.toString(), discovery, client }
  }

  async postToken(params) {
    const discovery = await this.discover()
    const client = this.read().clientInformation?.client
    if (!client?.client_id) throw new Error('FlowUs 客户端尚未注册，请重新授权')
    const form = new URLSearchParams({ ...params, client_id: client.client_id })
    const res = await this.fetchImpl(discovery.tokenEndpoint, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form.toString(), signal: AbortSignal.timeout(25000),
    })
    const text = await res.text()
    let j
    try { j = JSON.parse(text) } catch { j = null }
    if (!res.ok || !j?.access_token) {
      const err = new Error(`FlowUs 令牌请求失败（HTTP ${res.status}）：${sanitize(j?.error_description || j?.error || text)}`)
      err.status = res.status
      throw err
    }
    return j
  }

  saveTokens(j, previous = {}) {
    const now = Date.now()
    const tokens = {
      ...previous, ...j,
      refresh_token: j.refresh_token || previous.refresh_token,
      obtainedAt: now,
      expiresAt: j.expires_in ? now + Number(j.expires_in) * 1000 : (previous.expiresAt || 0),
      scope: j.scope || previous.scope || 'all',
    }
    this.update((d) => ({ ...d, tokens, updatedAt: now }))
    return tokens
  }

  async exchangeCode({ code, state }) {
    const doc = this.read()
    const pending = doc.pending
    if (!pending || !sameValue(pending.state, state)) throw new Error('FlowUs 授权回调 state 不匹配，请重新授权')
    const j = await this.postToken({ grant_type: 'authorization_code', code, redirect_uri: pending.redirectUrl, code_verifier: pending.verifier, resource: this.serverUrl })
    const tokens = this.saveTokens(j)
    this.update((d) => { const n = { ...d }; delete n.pending; return n })
    return tokens
  }

  async refreshAccessToken() {
    const doc = this.read()
    const t = doc.tokens
    if (!t?.refresh_token) throw new FlowusAuthError('FlowUs 授权已过期且没有刷新令牌，请在设置页重新授权')
    let j
    try {
      j = await this.postToken({ grant_type: 'refresh_token', refresh_token: t.refresh_token, resource: this.serverUrl })
    } catch (e) {
      throw new FlowusAuthError('FlowUs 授权刷新失败：' + sanitize(e.message) + '。请在设置页重新授权')
    }
    return this.saveTokens(j, t)
  }

  async getAccessToken({ forceRefresh = false } = {}) {
    const doc = this.read()
    let t = doc.tokens
    if (!t?.access_token) throw new FlowusAuthError('FlowUs 尚未授权，请在「设置 → B站笔记」点击连接 FlowUs 完成浏览器授权')
    const expiresAt = Number(t.expiresAt) || (Number(t.obtainedAt) + Number(t.expires_in || 0) * 1000)
    if (forceRefresh || (expiresAt && expiresAt - 60000 <= Date.now())) {
      if (t.refresh_token) t = await this.refreshAccessToken()
      else if (forceRefresh || (expiresAt && expiresAt <= Date.now())) throw new FlowusAuthError('FlowUs 授权已过期，请在设置页重新授权')
    }
    return t.access_token
  }
}

function browserCandidates(url, platform = process.platform) {
  if (platform === 'darwin') return [{ command: 'open', args: [url] }]
  if (platform === 'win32') return [
    { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] },
    { command: 'explorer.exe', args: [url] },
    { command: 'cmd', args: ['/c', 'start', '', `"${url}"`] },
  ]
  return [{ command: 'xdg-open', args: [url] }, { command: 'gio', args: ['open', url] }]
}

function tryLaunch(candidate, spawnImpl) {
  return new Promise((resolve) => {
    let settled = false
    const done = (r) => { if (!settled) { settled = true; resolve(r) } }
    try {
      const child = spawnImpl(candidate.command, candidate.args, { stdio: 'ignore', detached: true, windowsHide: true })
      child.once('error', (e) => done({ ok: false, detail: `${candidate.command}: ${e?.message || e}` }))
      child.once('spawn', () => { try { child.unref() } catch {} ; done({ ok: true }) })
    } catch (e) { done({ ok: false, detail: `${candidate.command}: ${e?.message || e}` }) }
  })
}

export async function openBrowser(url, { platform = process.platform, spawnImpl = spawn } = {}) {
  let detail = ''
  for (const c of browserCandidates(url, platform)) {
    const r = await tryLaunch(c, spawnImpl)
    if (r.ok) return { opened: true, command: c.command }
    detail += (detail ? '; ' : '') + (r.detail || 'failed')
  }
  return { opened: false, detail }
}

function resultPage(title, detail, ok = true) {
  const color = ok ? '#1f9d55' : '#c53030'
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(title)}</title><style>body{font:15px/1.7 "Microsoft YaHei",-apple-system,sans-serif;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;background:#f5f7fa;color:#1f2937}main{max-width:34rem;padding:2.4rem;border-radius:14px;background:#fff;border:1px solid #e5e7eb}h1{margin:0 0 .6rem;font-size:1.25rem;color:${color}}p{color:#4b5563;margin:.3rem 0}</style></head><body><main><h1>${esc(title)}</h1><p>${esc(detail)}</p><p>可以关闭此页面并回到 DeepSeek Harness。</p></main></body></html>`
}

// Interactive login: start loopback listener, print/open the consent URL, wait for the redirect.
export async function runFlowusLogin({
  serverUrl = DEFAULT_FLOWUS_SERVER_URL, statePath = flowusStatePath(), callbackPort = DEFAULT_CALLBACK_PORT,
  callbackPath = DEFAULT_CALLBACK_PATH, callbackHost = '127.0.0.1', clientName = DEFAULT_CLIENT_NAME,
  openBrowser: shouldOpen = true, timeoutMs = 300000, log = () => {}, onAuthorizationUrl = null, fetchImpl = fetch,
} = {}) {
  const oauth = new FlowusOAuth({ serverUrl, statePath, clientName, log, fetchImpl })
  const state = randomBytes(16).toString('hex')
  const host = callbackHost
  if (!/^(?:127(?:\.\d{1,3}){3}|::1|localhost)$/.test(host)) throw new Error('回调地址必须是本机回环地址')
  const server = createServer((req, res) => {
    const send = (status, title, detail, ok) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(resultPage(title, detail, ok)) }
    if ((req.method || 'GET').toUpperCase() !== 'GET') { res.writeHead(405, { allow: 'GET' }); res.end(); return }
    let u
    try { u = new URL(req.url || '/', `http://${host}`) } catch { res.writeHead(400); res.end(); return }
    if (u.pathname !== callbackPath) { res.writeHead(404); res.end('not found'); return }
    if (!sameValue(u.searchParams.get('state') || '', state)) { send(400, '已忽略回调', 'state 校验未通过，授权仍在等待。', false); return }
    const err = u.searchParams.get('error')
    if (err) {
      const msg = `${err}${u.searchParams.get('error_description') ? ' (' + u.searchParams.get('error_description') + ')' : ''}`
      send(400, 'FlowUs 授权失败', msg.slice(0, 200), false)
      finish(new Error('FlowUs 授权被拒绝：' + msg.slice(0, 200)))
      return
    }
    const code = u.searchParams.get('code')
    if (!code) { send(400, '缺少授权码', '回调地址没有 code 参数。', false); finish(new Error('FlowUs 授权回调缺少 code')); return }
    send(200, 'FlowUs 已授权', 'B站笔记已收到授权码，正在完成连接。', true)
    finish(null, code, state)
  })
  let settled = false
  let resolveDone, rejectDone
  const done = new Promise((resolve, reject) => { resolveDone = resolve; rejectDone = reject })
  done.catch(() => {})
  const finish = (err, code, st) => {
    if (settled) return
    settled = true
    if (err) rejectDone(err); else resolveDone({ code, state: st })
  }
  const listen = (port) => new Promise((resolve, reject) => {
    const onError = (e) => { server.removeListener('listening', onOk); reject(e) }
    const onOk = () => { server.removeListener('error', onError); resolve() }
    server.once('error', onError); server.once('listening', onOk); server.listen(port, host)
  })
  let port = callbackPort
  try { await listen(port) } catch (e) {
    if (e?.code !== 'EADDRINUSE' || !callbackPort) throw e
    await listen(0); port = server.address().port
  }
  if (!port) port = server.address().port
  const redirectUrl = `http://${host}:${port}${callbackPath}`
  let timer
  try {
    const { url } = await oauth.buildAuthorizationUrl({ redirectUrl, state })
    log('flowus: authorization URL ready')
    try { await onAuthorizationUrl?.(url) } catch {}
    if (shouldOpen) {
      const opened = await openBrowser(url)
      if (!opened.opened) log('flowus: could not open browser automatically; open the authorization URL manually')
    }
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`等待 FlowUs 浏览器授权超时（${Math.round(timeoutMs / 1000)} 秒）`)), timeoutMs); timer.unref?.() })
    const { code, state: cbState } = await Promise.race([done, timeout])
    await oauth.exchangeCode({ code, state: cbState })
    log('flowus: authorized via OAuth')
    return { ok: true, authorizationUrl: url, redirectUrl, status: oauth.status() }
  } finally {
    if (timer) clearTimeout(timer)
    try { server.closeAllConnections?.() } catch {}
    await new Promise((r) => server.close(() => r()))
  }
}
