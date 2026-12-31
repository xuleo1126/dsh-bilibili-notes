import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NotesDb } from './state.js'
import { BrowserObserver } from './observer.js'
import { fetchCourseMeta, collectEvidence, fetchScreeningSample } from './bilibili.js'
import { transcribeVideo } from './transcribe.js'
import { classifyCourse, summarizeCourse } from './ai.js'
import { DocBuilder, findDocxPython } from './docs.js'
import { SessionDeliverer } from './delivery.js'
import { FlowusOAuth, flowusStatePath, runFlowusLogin, DEFAULT_FLOWUS_SERVER_URL } from './flowus-auth.js'
import { FlowusPublisher } from './flowus-notes.js'
import { UpdateChecker, readLocalVersion } from './update-check.js'
import { CourseNotesService } from './service.js'
import { ensureDir, atomicWriteJson, readJson, cleanError } from './util.js'

export const name = 'dsh-bilibili-notes'
export const inject = ['tools', 'llm', 'agents']
const PKG = join(dirname(fileURLToPath(import.meta.url)), '..')

export const DEFAULTS = {
  enabled: true, pollIntervalMs: 8000, stablePolls: 2, workspaceDir: null, outputDir: null,
  provider: null, model: null, maxTokens: 8192, reasoningEffort: 'low', autoDeliver: true, maxAttempts: 4, retryBaseMs: 60000,
  flowusEnabled: true, flowusServerUrl: DEFAULT_FLOWUS_SERVER_URL, flowusRootTitle: 'B站课程笔记', flowusCallbackPort: 42813, flowusCallbackPath: '/callback',
  screeningSeconds: 300, classifyMaxTokens: 1200, minClassifyConfidence: 0.6, minCourseDurationSec: 30,
  updateCheck: true, updateRepo: 'xuleo1126/dsh-bilibili-notes', updateBranch: 'main', updateCheckIntervalMs: 21600000,
  asr: true, asrModel: 'small', asrDevice: 'cpu', asrPython: 'python', ffmpegPath: 'ffmpeg',
  transcribeTimeoutMs: 1800000, downloadTimeoutMs: 180000, asrMaxAudioMb: 250, saveAudioDebug: false,
  deliveryTimeoutMs: 120000,
}

export function resolveConfig(raw) {
  const cfg = { ...DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) }
  cfg.workspaceDir = cfg.workspaceDir || process.cwd()
  cfg.outputDir = cfg.outputDir || join(cfg.workspaceDir, '课程笔记')
  for (const k of ['pollIntervalMs','stablePolls','maxTokens','maxAttempts','retryBaseMs','deliveryTimeoutMs']) if (!(Number(cfg[k]) > 0)) throw new Error('dsh-bilibili-notes: invalid ' + k)
  for (const k of ['autoDeliver','asr']) if (typeof cfg[k] !== 'boolean') throw new Error('dsh-bilibili-notes: ' + k + ' must be boolean')
  if (typeof cfg.flowusEnabled !== 'boolean') throw new Error('dsh-bilibili-notes: flowusEnabled must be boolean')
  return cfg
}

function resolveModel(ctx, config) {
  if (config.provider && config.model) return { provider: config.provider, model: config.model }
  try { const sel = ctx.get?.('agentDefaultModel')?.currentSelection?.(); if (sel?.provider && sel?.model) return { provider: sel.provider, model: sel.model } } catch {}
  try { const ps = ctx.llm?.listProviders?.() ?? []; for (const p of ps) { const m = p.models?.[0]?.id ?? p.defaultModel ?? p.model; if (p.id && m) return { provider: p.id, model: m } } } catch {}
  throw new Error('没有可用的 DSH 默认模型')
}

function makeLlm(ctx, config, log = () => {}) {
  return async function llmCall(system, user, maxTokens) {
    const m = resolveModel(ctx, config)
    const ac = new AbortController(); const timer = setTimeout(() => ac.abort(new Error('模型调用超时')), 180000)
    try {
      const stream = ctx.llm.stream({ provider: m.provider, model: m.model, reasoningEffort: config.reasoningEffort || undefined, system, messages: [{ role: 'user', id: randomUUID(), content: [{ type: 'text', text: user }] }], maxTokens: maxTokens ?? config.maxTokens, signal: ac.signal })
      let text = ''; let blockText = ''; let reasoningChars = 0; let finish = ''; const counts = {}
      for await (const chunk of stream) {
        const type = String(chunk?.type || 'unknown'); counts[type] = (counts[type] || 0) + 1
        if (type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
        else if (type === 'text-delta' && typeof chunk.delta === 'string') text += chunk.delta
        else if (type === 'reasoning-delta' && typeof chunk.text === 'string') reasoningChars += chunk.text.length
        else if (type === 'block-end' && chunk.block?.type === 'text' && typeof chunk.block.text === 'string') blockText += chunk.block.text
        else if (type === 'finish') finish = typeof chunk.reason === 'string' ? chunk.reason : JSON.stringify(chunk.reason || '')
      }
      if (!text.trim() && blockText.trim()) text = blockText
      if (!text.trim()) {
        log(`llm empty model=${m.provider}/${m.model} maxTokens=${maxTokens ?? config.maxTokens} types=${JSON.stringify(counts)} finish=${finish} reasoningChars=${reasoningChars}`)
        throw new Error('模型没有返回文本' + (finish ? '（结束原因 ' + finish + '）' : ''))
      }
      if (finish && !['stop', 'length'].includes(finish)) log('llm finish=' + finish + ' model=' + m.provider + '/' + m.model)
      return text
    } finally { clearTimeout(timer) }
  }
}

function makeLogger(dataDir) {
  const file = join(dataDir, 'app.log')
  return function log(message) {
    const line = `[${new Date().toISOString()}] ${String(message).replace(/\s+/g, ' ').slice(0, 1000)}\n`
    try { ensureDir(dataDir); if (existsSync(file) && statSync(file).size > 2 * 1024 * 1024) renameSync(file, file + '.1'); appendFileSync(file, line, 'utf8') } catch {}
  }
}

function statusText(s) {
  const l = s.lastObservation
  const u = s.update || null
  const rows = [
    `B站笔记：${s.enabled ? '观察中' : '已暂停'}${s.running ? '，整理中' : ''}`,
    ...(s.version ? [`当前版本：v${s.version}`] : []),
    ...(u?.hasUpdate ? [`发现新版本：v${u.latestVersion}（当前 v${u.currentVersion}）→ ${u.url}`] : []),
    `最近观察：${l ? (l.supported ? l.title : (l.url ? '当前不是 B 标准视频页' : '当前不是受支持的浏览器窗口')) : '尚未观察'}`,
    ...(s.lastObserveError ? ['观察错误：' + s.lastObserveError] : []),
    `已归档：${s.totalLessons} 节 / ${s.subjects.length} 个学科`,
    ...s.recent.slice(0, 8).map((r) => `- ${r.title || r.key}：${r.status}${r.stage ? ' · ' + r.stage : ''}${r.lastError ? ' · ' + r.lastError : ''}`),
  ]
  return rows.join('\n')
}

export function apply(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig)
  ensureDir(config.outputDir); const dataDir = join(config.outputDir, '.course-notes'); ensureDir(dataDir)
  const settingsFile = join(dataDir, 'settings.json')
  const saved = readJson(settingsFile, {}); if (typeof saved.enabled === 'boolean') config.enabled = saved.enabled
  const db = new NotesDb(dataDir); const log = makeLogger(dataDir)
  const observer = new BrowserObserver({ scriptPath: join(PKG, 'scripts', 'observe.ps1'), outPath: join(dataDir, 'observer.json') })
  const llmCall = makeLlm(ctx, config, log)
  const deliverer = new SessionDeliverer({ ctx, config, log })
  const builder = new DocBuilder({ outputDir: config.outputDir, python: findDocxPython() })
  const oauth = new FlowusOAuth({ serverUrl: config.flowusServerUrl, statePath: flowusStatePath(), log })
  const flowusPublisher = new FlowusPublisher({ oauth, serverUrl: config.flowusServerUrl, rootTitle: config.flowusRootTitle, log })
  const version = readLocalVersion()
  const updateChecker = new UpdateChecker({
    currentVersion: version, repo: config.updateRepo, branch: config.updateBranch,
    intervalMs: Number(config.updateCheckIntervalMs) > 0 ? Number(config.updateCheckIntervalMs) : 21600000, log,
  })
  if (config.updateCheck !== false) {
    const kick = () => { updateChecker.check().catch(() => {}) }
    const updateTimer = setTimeout(kick, 4000); if (typeof updateTimer.unref === 'function') updateTimer.unref()
    const interval = setInterval(kick, Math.max(600000, Number(config.updateCheckIntervalMs) || 21600000)); if (typeof interval.unref === 'function') interval.unref()
    ctx.effect(() => () => { clearTimeout(updateTimer); clearInterval(interval) }, 'dsh-bilibili-notes: update check')
  }
  let flowusLogin = { status: 'idle' }
  function startFlowusLogin() {
    if (flowusLogin.status === 'waiting') return
    flowusLogin = { status: 'waiting', startedAt: Date.now(), authorizationUrl: '' }
    runFlowusLogin({
      serverUrl: config.flowusServerUrl, callbackPort: Number(config.flowusCallbackPort) || 42813, callbackPath: config.flowusCallbackPath || '/callback',
      openBrowser: true, timeoutMs: 300000, log,
      onAuthorizationUrl: (url) => { flowusLogin.authorizationUrl = url },
    }).then(() => {
      flowusLogin = { status: 'authorized', finishedAt: Date.now() }
      publisherReset()
      log('flowus login completed via settings')
    }).catch((e) => {
      flowusLogin = { status: 'error', error: cleanError(e), finishedAt: Date.now(), authorizationUrl: flowusLogin.authorizationUrl || '' }
      log('flowus login failed: ' + cleanError(e))
    })
  }
  function publisherReset() {
    try { flowusPublisher.client = null } catch {}
  }
  const service = new CourseNotesService({
    config, db, observer, builder, deliverer, log, flowus: flowusPublisher,
    fetchMeta: async (ident) => fetchCourseMeta(ident),
    collectScreening: async (meta) => fetchScreeningSample(meta, {
      config, tempDir: join(dataDir, 'work', `screen-${meta.bvid}-p${meta.page}-${Date.now()}`),
      transcribe: (m, opts) => transcribeVideo(m, { ...opts, config }),
    }),
    collectEvidence: async (meta) => collectEvidence(meta, { config, tempDir: join(dataDir, 'work', `${meta.bvid}-p${meta.page}-${Date.now()}`), transcribe: (m, opts) => transcribeVideo(m, { ...opts, config }) }),
    classify: (meta, subjects, sample) => classifyCourse({ llmCall, meta, subjects, sample, maxTokens: config.classifyMaxTokens || 1200 }),
    summarize: (meta, evidence) => summarizeCourse({ llmCall, meta, evidence, maxTokens: config.maxTokens }),
  })

  const persistEnabled = (on) => { config.enabled = !!on; service.setEnabled(!!on); atomicWriteJson(settingsFile, { enabled: !!on, savedAt: Date.now() }) }
  ctx.effect(() => { service.start(); log('started outputDir=' + config.outputDir); return () => { service.stop(); log('stopped') } }, 'dsh-bilibili-notes: service')

  ctx.effect(() => ctx.tools.register({
    name: 'video_notes_status', description: '查看 B站笔记：前台 B 站课程观察是否开启、最近观察、学科与课程数量、排队/重试/失败原因和投递状态。',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: statusText(v) }] },
    async execute() { return { ...service.status(), version, update: updateChecker.state } },
  }), 'dsh-bilibili-notes: status tool')

  ctx.effect(() => ctx.tools.register({
    name: 'video_notes_check', description: '立即观察一次前台浏览器并处理到期的课程任务。仍遵守去重与退避；同一视频不会再次生成或投递。可选 url 仅在用户明确指定时手动确认该 B 站视频；不会绕过去重。',
    parameters: { type: 'object', properties: { url: { type: 'string', description: '可选：明确的 B 站标准视频页 URL（手动确认用）' } } },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: statusText(v) }] },
    async execute(args) { if (args && typeof args.url === 'string' && args.url.trim()) await service.checkUrl(args.url.trim()); else await service.pollOnce(); return { ...service.status(), version, update: updateChecker.state } },
  }), 'dsh-bilibili-notes: check tool')

  function snapshot() { return { ok: true, ...service.status(), outputDir: config.outputDir, workspaceDir: config.workspaceDir, version, update: updateChecker.state, flowus: { ...oauth.status(), login: flowusLogin, rootTitle: config.flowusRootTitle } } }
  const send = (res, status, value) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)) }
  async function readBody(req) { let s = ''; for await (const chunk of req) { s += chunk; if (s.length > 65536) throw new Error('请求过大') } if (!s) return {}; return JSON.parse(s) }
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({ kind: 'prefix', path: '/course-notes/api', auth: 'required', handler: async (req, res) => {
      try {
        const u = new URL(req.url || '/', 'http://localhost'); const p = u.pathname.replace(/^\/course-notes\/api/, '')
        if (req.method === 'GET' && p === '/state') { send(res, 200, snapshot()); return }
        if (req.method === 'POST') {
          const body = await readBody(req)
          if (p === '/toggle') { persistEnabled(!!body.enabled); send(res, 200, { ok: true, state: snapshot() }); return }
          if (p === '/check') { if (typeof body.url === 'string' && body.url.trim()) await service.checkUrl(body.url.trim()); else await service.pollOnce(); send(res, 200, { ok: true, state: snapshot() }); return }
          if (p === '/flowus/login') { startFlowusLogin(); send(res, 200, { ok: true, state: snapshot() }); return }
          if (p === '/check-update') { await updateChecker.check({ force: true }); send(res, 200, { ok: true, state: snapshot() }); return }
          if (p === '/retry') { const ok = typeof body.key === 'string' ? service.retry(body.key) : false; send(res, 200, { ok: true, retried: ok, state: snapshot() }); return }
          if (p === '/retry-all') { const n = service.retryAllFailed(); send(res, 200, { ok: true, retried: n, state: snapshot() }); return }
        }
        send(res, 404, { ok: false, message: 'not found' })
      } catch (e) { send(res, 500, { ok: false, message: cleanError(e) }) }
    } }), 'dsh-bilibili-notes: settings API')
  })

  return { service, status: () => service.status(), setEnabled: persistEnabled, retry: (k) => service.retry(k), retryAllFailed: () => service.retryAllFailed(), config, oauth, flowusPublisher, updateChecker, startFlowusLogin, snapshot }
}
