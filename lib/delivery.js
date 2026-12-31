import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { basename, resolve, join } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const normPath = (p) => resolve(String(p)).replace(/^\\\\\?\\/, '').toLowerCase()

export class SessionDeliverer {
  constructor({ ctx, config, log = () => {} }) { this.ctx = ctx; this.config = config; this.log = log; this._def = null }
  absDoc(rel) { return resolve(this.config.outputDir, rel.split('/').join(requireSep())) }
  async getOrch() {
    if (this._orch) return this._orch
    const candidates = []
    if (process.env.DSH_PROFILE_DIR) candidates.push(process.env.DSH_PROFILE_DIR)
    try { for (const x of readdirSync(join(homedir(), '.dsh', 'profiles'))) candidates.push(join(homedir(), '.dsh', 'profiles', x)) } catch {}
    candidates.push(join(homedir(), '.dsh', 'profiles', 'desktop'), join(homedir(), '.dsh', 'profiles', 'web'))
    let modPath = ''
    for (const base of candidates) { const p = join(base, 'node_modules', '@escapekarma49', 'dsh-memory-evolve', 'lib', 'session-orch.js'); if (existsSync(p)) { modPath = p; break } }
    if (!modPath) throw new Error('找不到 dsh-memory-evolve 的会话编排模块')
    const mod = await import(pathToFileURL(modPath).href)
    const dataDir = process.env.DSH_MEMORY_DIR || join(homedir(), '.dsh', 'memories', 'session-orch')
    const store = new mod.SessionOrchStore(join(dataDir, dataDir.endsWith('session-orch') ? '' : 'session-orch'))
    const baseCtx = this.ctx
    const compatCtx = new Proxy(baseCtx, { get(target, prop, receiver) {
      if (['sessionTitle', 'sessionPersistence', 'sessionQuery', 'settings', 'workspaceRegistry'].includes(prop)) {
        try { const v = typeof target.get === 'function' ? target.get(prop) : undefined; if (v !== undefined) return v } catch {}
      }
      return Reflect.get(target, prop, receiver)
    } })
    this._orch = new mod.SessionOrch(compatCtx, { store })
    this.log('memory-evolve SessionOrch ready: ' + modPath)
    return this._orch
  }
  async callDeSession(args) {
    // Reuse dsh-memory-evolve's own SessionOrch class and its spawn record store.
    // The active de_session tool is scoped to PTC's run_code root; this Host-side
    // background job cannot select that PTC root, so it instantiates the same public
    // orchestration object from the installed plugin and calls its spawn/rename/wake.
    const orch = await this.getOrch()
    if (args.action === 'spawn') return orch.spawn({ ...args, by: 'dsh-bilibili-notes' })
    if (args.action === 'rename') return orch.rename({ sessionId: args.sessionId, title: args.title, alias: args.alias })
    if (args.action === 'wake') return orch.wake({ sessionId: args.sessionId, prompt: args.prompt })
    throw new Error('unsupported memory-evolve session action: ' + args.action)
  }
  async resolveModel() {
    if (this.config.provider && this.config.model) return { provider: this.config.provider, model: this.config.model }
    try {
      const sel = this.ctx.get?.('agentDefaultModel')?.currentSelection?.()
      if (sel?.provider && sel?.model) return { provider: sel.provider, model: sel.model }
    } catch {}
    throw new Error('找不到可用于新会话的默认模型')
  }
  buildPrompt(lesson, subject, docs) {
    const files = [
      { path: docs.noteAbs, description: `《${lesson.title}》的单视频知识笔记（Word）：核心知识、知识地图、观众关注点与资料限制` },
    ].filter((x) => existsSync(x.path))
    const flowusLine = docs.flowusUrl ? `FlowUs 页面（同一份笔记已保存到「B站课程笔记」）：${docs.flowusUrl}` : ''
    return [
      '这是「B站笔记」自动生成的一条课程笔记交付任务。Word 文档和 FlowUs 页面已经由后台生成并验证，请不要再抓取、研究、改写或重新总结，也不要修改文件。',
      '',
      `课程：${lesson.title}`, `学科：${subject.name}`, flowusLine, '',
      '请完成以下两件交付：',
      '1. 调用 present 工具，files 使用下面这个已存在的 Word 文件，原样传入 path：',
      JSON.stringify(files, null, 2),
      '2. 用 1～2 句中文告诉用户这是哪门课，并附上 FlowUs 页面链接（如有）。不要在回复里重复长篇总结。',
      '交付结束后，如本会话提供 dsh-memory-evolve 的 memory 工具，请按其约定把这次学习进展简短记入项目／每日日志（不要绕过确认写关键记忆，也不要把整份笔记塞进记忆）。',
      '',
      '不要伪造文件路径；不要重新生成文档。',
    ].join('\n')
  }
  buildReminder(lesson, subject, docs) {
    const files = [{ path: docs.noteAbs, description: '单视频知识笔记（Word）' }].filter((x) => existsSync(x.path))
    const line = docs.flowusUrl ? `\nFlowUs 页面：${docs.flowusUrl}` : ''
    return '这是B站笔记对同一条课程笔记的投递重试，文档已经生成，请不要重新抓取、研究、改写或重新总结，也不要修改文件。\n请现在调用一次 present 工具，files 原样使用：' + JSON.stringify(files, null, 2) + line + '\n然后给一句阅读引导语。'
  }
  hasPresented(sessionId, expected) {
    let agent
    try { agent = this.ctx.agents?.get?.(sessionId) } catch {}
    let evs = []
    try { evs = agent?.session?.snapshotEvents?.() || agent?.session?.events || [] } catch {}
    let files = []
    let turnEnded = false
    for (const e of evs) {
      if (e?.type === 'deliverables/presented') {
        const fs = e.data?.files || e.files || []
        for (const f of fs) if (f?.path) files.push(f.path)
      }
      if (e?.type === 'turn/end') turnEnded = true
    }
    const have = new Set(files.map(normPath))
    return { ok: expected.length > 0 && expected.every((p) => have.has(normPath(p))), agent, turnEnded, files }
  }
  async waitForPresent(sessionId, expected, timeoutMs) {
    const end = Date.now() + timeoutMs
    let sawRunning = false
    while (Date.now() < end) {
      const r = this.hasPresented(sessionId, expected)
      if (r.ok) return true
      if (r.agent?.status === 'running') sawRunning = true
      if (r.turnEnded && (r.agent?.status === 'idle' || sawRunning)) return false
      await sleep(1200)
    }
    return false
  }
  async deliver(lesson, subject, onUpdate) {
    const docs = lesson.docs || {}
    const noteAbs = this.absDoc(docs.note)
    if (!existsSync(noteAbs)) throw new Error('待投递的 Word 文档不存在')
    const expected = [noteAbs]
    const filesForPrompt = { noteAbs, flowusUrl: lesson.flowus?.url || '' }
    const d = lesson.delivery || {}
    let sessionId = d.sessionId
    if (!sessionId) {
      const model = await this.resolveModel()
      const prompt = this.buildPrompt(lesson, subject, filesForPrompt)
      const res = await this.callDeSession({ action: 'spawn', prompt, cwd: this.config.workspaceDir, provider: model.provider, model: model.model })
      if (!res?.ok || !res.sessionId) throw new Error('新会话创建失败：' + String(res?.message || '无 sessionId').slice(0,400))
      sessionId = res.sessionId
      lesson.delivery = { sessionId, status: 'pending', createdAt: Date.now(), title: lesson.title }
      try { onUpdate?.() } catch {}
      const short = Array.from(lesson.title).slice(0, 18).join('')
      try { await this.callDeSession({ action: 'rename', sessionId, title: `课程笔记 · ${subject.name} · ${short}` }) } catch (e) { this.log('rename delivery session: ' + e.message) }
    } else {
      // Reuse the session; if delivery already landed (e.g. previous verification raced
      // with a newer session API), do not send a duplicate reminder.
      if (this.hasPresented(sessionId, expected).ok) return { sessionId, verified: true, files: expected };
      const p = this.buildReminder(lesson, subject, filesForPrompt)
      await this.callDeSession({ action: 'wake', sessionId, prompt: p })
    }
    const ok = await this.waitForPresent(sessionId, expected, Number(this.config.deliveryTimeoutMs || 120000))
    if (!ok) {
      lesson.delivery = { ...(lesson.delivery || {}), sessionId, status: 'pending_verification' }
      try { onUpdate?.() } catch {}
      throw new Error('新会话已创建，但还没有确认 present 成功；将重试投递到同一会话：' + sessionId)
    }
    return { sessionId, verified: true, files: expected }
  }
}

function requireSep() { return (globalThis.process?.platform === 'win32') ? '\\' : '/' }
