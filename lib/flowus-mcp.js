// Minimal MCP (Streamable HTTP, JSON-RPC 2.0) client for the built-in FlowUs integration.
// Uses only Node's global fetch/streams so the plugin stays self-contained across machines.
import { FlowusAuthError, DEFAULT_FLOWUS_SERVER_URL } from './flowus-auth.js'

export const MCP_PROTOCOL_VERSION = '2025-06-18'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const clean = (s) => String(s || '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300)

export class FlowusMcpError extends Error {
  constructor(message, { code, status } = {}) {
    super(message)
    this.name = 'FlowusMcpError'
    if (code !== undefined) this.code = code
    if (status !== undefined) this.status = status
  }
}

export function parseSseEvents(text) {
  const out = []
  for (const block of String(text || '').split(/\r?\n\r?\n/)) {
    const data = []
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
    }
    if (!data.length) continue
    try { out.push(JSON.parse(data.join('\n'))) } catch {}
  }
  return out
}

export { parseSseEvents as parseMcpSse }

export class FlowusMcpClient {
  constructor({ oauth, serverUrl = DEFAULT_FLOWUS_SERVER_URL, log = () => {}, fetchImpl = fetch, clientName = 'dsh-bilibili-notes', clientVersion = '0.1.4', timeoutMs = 90000 } = {}) {
    this.oauth = oauth
    this.serverUrl = serverUrl
    this.log = log
    this.fetchImpl = fetchImpl
    this.clientName = clientName
    this.clientVersion = clientVersion
    this.timeoutMs = timeoutMs
    this.sessionId = ''
    this.protocolVersion = MCP_PROTOCOL_VERSION
    this.serverInfo = null
    this.instructions = ''
    this.tools = []
    this._id = 0
    this._queue = Promise.resolve()
  }

  nextId() { return ++this._id }

  queue(task) {
    const run = this._queue.then(task, task)
    this._queue = run.then(() => undefined, () => undefined)
    return run
  }

  headers(extra = {}, withSession = true) {
    const h = {
      'content-type': 'application/json', accept: 'application/json, text/event-stream',
      'user-agent': `${this.clientName}/${this.clientVersion}`, ...extra,
    }
    if (withSession && this.sessionId) h['mcp-session-id'] = this.sessionId
    if (withSession && this.protocolVersion) h['mcp-protocol-version'] = this.protocolVersion
    return h
  }

  async parseResponse(res, wantId) {
    const ct = String(res.headers.get('content-type') || '').toLowerCase()
    if (ct.includes('text/event-stream') && res.body) {
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          buf += decoder.decode(value, { stream: true })
          let idx
          while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
            const block = buf.slice(0, idx)
            buf = buf.slice(idx).replace(/^\r?\n\r?\n/, '')
            const msgs = parseSseEvents(block)
            for (const m of msgs) if (wantId === undefined || m.id === wantId) return m
          }
        }
        for (const m of parseSseEvents(buf)) if (wantId === undefined || m.id === wantId) return m
        throw new FlowusMcpError('FlowUs MCP 返回了空的 SSE 响应')
      } finally { try { await reader.cancel() } catch {} }
    }
    const text = await res.text()
    if (!text.trim()) return null
    let j
    try { j = JSON.parse(text) } catch { throw new FlowusMcpError('FlowUs MCP 响应不是合法 JSON：' + clean(text)) }
    if (Array.isArray(j)) return j.find((m) => wantId === undefined || m.id === wantId) || j[0] || null
    return j
  }

  async post(message, { withSession = true, idempotent = false, timeoutMs = this.timeoutMs, allowAuthRetry = true, allowSessionRetry = true, gatewayRetries = 3 } = {}) {
    for (let attempt = 0; ; attempt++) {
      let accessToken
      try { accessToken = await this.oauth.getAccessToken() } catch (e) { throw e instanceof FlowusAuthError ? e : new FlowusAuthError(clean(e.message)) }
      const headers = this.headers({ authorization: `Bearer ${accessToken}` }, withSession)
      let res
      try {
        res = await this.fetchImpl(this.serverUrl, { method: 'POST', headers, body: JSON.stringify(message), signal: AbortSignal.timeout(timeoutMs) })
      } catch (e) {
        if (idempotent && attempt < gatewayRetries) { await sleep(500 * 2 ** attempt); continue }
        throw new FlowusMcpError('FlowUs MCP 网络错误：' + clean(e.message || e))
      }
      if (res.status === 401 && allowAuthRetry) {
        try { await this.oauth.refreshAccessToken() } catch (e) { throw e instanceof FlowusAuthError ? e : new FlowusAuthError(clean(e.message)) }
        return this.post(message, { withSession, idempotent, timeoutMs, allowAuthRetry: false, allowSessionRetry, gatewayRetries })
      }
      if (res.status === 401) throw new FlowusAuthError('FlowUs 授权无效或已过期，请在设置页重新授权')
      if (res.status === 404 && withSession && allowSessionRetry && message.method !== 'initialize') {
        await this.resetSession()
        return this.post(message, { withSession, idempotent, timeoutMs, allowAuthRetry, allowSessionRetry: false, gatewayRetries })
      }
      if (res.status === 202 || res.status === 204) return null
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        if (attempt < gatewayRetries) { await sleep(500 * 2 ** attempt); continue }
        throw new FlowusMcpError(`FlowUs 网关暂时不可用（HTTP ${res.status}）`, { status: res.status })
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        if (idempotent && attempt < gatewayRetries && (res.status === 429 || res.status >= 500)) { await sleep(500 * 2 ** attempt); continue }
        throw new FlowusMcpError(`FlowUs MCP HTTP ${res.status}：${clean(text)}`, { status: res.status })
      }
      const msg = await this.parseResponse(res, message.id)
      if (!msg) return null
      if (msg.error) {
        const code = msg.error.code
        const emsg = clean(msg.error.message || JSON.stringify(msg.error))
        if (code === -32001 && withSession && allowSessionRetry && message.method !== 'initialize') {
          await this.resetSession()
          return this.post(message, { withSession, idempotent, timeoutMs, allowAuthRetry, allowSessionRetry: false, gatewayRetries })
        }
        if (code === -32002) {
          if (attempt < 3) { await sleep(300 * (attempt + 1)); continue }
          throw new FlowusMcpError('FlowUs MCP 同时调用过多：' + emsg, { code })
        }
        throw new FlowusMcpError(`FlowUs MCP 错误 ${code ?? ''}：${emsg}`, { code })
      }
      return msg
    }
  }

  async resetSession() {
    this.sessionId = ''
    this._initialized = false
    await this.initialize()
  }

  async initialize() {
    const id = this.nextId()
    const res = await this.rawInitialize(id)
    return res
  }

  async rawInitialize(id) {
    const message = {
      jsonrpc: '2.0', id, method: 'initialize',
      params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: this.clientName, version: this.clientVersion } },
    }
    // Custom post that captures the session header; avoid recursion via _initialized.
    const run = async (allowAuth = true) => {
      const token = await this.oauth.getAccessToken()
      const res = await this.fetchImpl(this.serverUrl, { method: 'POST', headers: this.headers({ authorization: `Bearer ${token}` }, false), body: JSON.stringify(message), signal: AbortSignal.timeout(this.timeoutMs) })
      if (res.status === 401 && allowAuth) { await this.oauth.refreshAccessToken(); return run(false) }
      if (res.status === 401) throw new FlowusAuthError('FlowUs 授权无效或已过期，请在设置页重新授权')
      if (res.status !== 200) {
        const t = await res.text().catch(() => '')
        throw new FlowusMcpError(`FlowUs MCP 初始化失败（HTTP ${res.status}）：${clean(t)}`, { status: res.status })
      }
      const sid = res.headers.get('mcp-session-id')
      if (sid) this.sessionId = sid
      const msg = await this.parseResponse(res, id)
      if (!msg || msg.error) throw new FlowusMcpError('FlowUs MCP 初始化失败：' + clean(msg?.error?.message || '无响应'))
      this.protocolVersion = msg.result?.protocolVersion || MCP_PROTOCOL_VERSION
      this.serverInfo = msg.result?.serverInfo || null
      this.instructions = msg.result?.instructions || ''
      return msg.result
    }
    const result = await run()
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' }, { idempotent: false, allowAuthRetry: false })
    return result
  }

  async ensureInitialized() {
    if (!this.sessionId) await this.initialize()
  }

  async listTools() {
    return this.queue(async () => {
      await this.ensureInitialized()
      const tools = []
      let cursor
      for (let page = 0; page < 20; page++) {
        const msg = await this.post({ jsonrpc: '2.0', id: this.nextId(), method: 'tools/list', params: cursor ? { cursor } : {} }, { idempotent: true })
        const got = msg?.result?.tools || []
        tools.push(...got)
        cursor = msg?.result?.nextCursor
        if (!cursor) break
      }
      this.tools = tools
      return tools
    })
  }

  async callTool(name, args = {}, { idempotent = false } = {}) {
    return this.queue(async () => {
      await this.ensureInitialized()
      const id = this.nextId()
      const msg = await this.post({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args || {} } }, { idempotent })
      const result = msg?.result
      if (!result) throw new FlowusMcpError(`FlowUs 工具 ${name} 没有返回结果`)
      const text = (Array.isArray(result.content) ? result.content : []).map((b) => b?.type === 'text' ? String(b.text || '') : `[${b?.type || 'block'}]`).join('\n')
      if (result.isError) throw new FlowusMcpError(`FlowUs 工具 ${name} 执行失败：${clean(text)}`)
      return { text, structuredContent: result.structuredContent, raw: result }
    })
  }

  // Parse structuredContent or a JSON text result into an object when possible.
  static asJson(out) {
    if (out?.structuredContent && typeof out.structuredContent === 'object') return out.structuredContent
    const t = String(out?.text || '').trim()
    if (!t) return null
    try { return JSON.parse(t) } catch {}
    const a = t.indexOf('{'), b = t.lastIndexOf('}')
    if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)) } catch {} }
    return null
  }
}
