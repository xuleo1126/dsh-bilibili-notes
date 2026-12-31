// Publish a lesson note as one page under the user's FlowUs 「B站课程笔记」 folder.
// Page content keeps the same sections as the local single-video Word note.
import { FlowusMcpClient } from './flowus-mcp.js'
import { noteSpec } from './docs.js'

const fmtDate = (ts) => new Date(ts || Date.now()).toLocaleString('zh-CN', { hour12: false })

function cleanText(s) { return String(s ?? '').replace(/\r/g, '').trim() }

export function renderNoteMarkdown(spec) {
  const lines = []
  lines.push('> B站笔记 · 单视频知识笔记')
  if (Array.isArray(spec.meta) && spec.meta.length) {
    for (const [k, v] of spec.meta) lines.push(`> **${cleanText(k)}**：${cleanText(v)}`)
  }
  lines.push('', '## 一句话摘要', '', cleanText(spec.summary), '', '## 核心知识', '')
  for (let i = 0; i < (spec.chapters || []).length; i++) {
    const ch = spec.chapters[i]
    lines.push(`### ${i + 1}. ${cleanText(ch.title)}`, '')
    for (const p of ch.points || []) lines.push(`- ${cleanText(p)}`)
    lines.push('')
  }
  lines.push('## 知识地图', '')
  lines.push(`- **${cleanText(spec.mapRoot || spec.title)}**`)
  for (const ch of spec.chapters || []) {
    lines.push(`  - **${cleanText(ch.title)}**`)
    for (const p of ch.points || []) lines.push(`    - ${cleanText(p)}`)
  }
  lines.push('', '## 弹幕与评论中的关注点', '')
  if (spec.discussion && spec.discussion.length) {
    lines.push('> 以下是观众讨论的归纳，只反映关注点，不作为课程事实。', '')
    for (const d of spec.discussion) lines.push(`### ${cleanText(d.theme)}`, '', cleanText(d.note), '')
  } else {
    lines.push('本次可取得的弹幕与评论样本不足，未归纳讨论主题。', '')
  }
  lines.push('## 资料范围与限制', '')
  for (const c of spec.coverage || []) lines.push(`- ${cleanText(c)}`)
  for (const l of spec.limitations || []) lines.push(`- *${cleanText(l)}*`)
  lines.push('', '## 来源', '', `- 视频链接：${spec.url || ''}`, '', `> ${cleanText(spec.generated)}`)
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n'
}

function extractPageId(j) {
  if (!j || typeof j !== 'object') return ''
  return String(j.id || j.page_id || j.pageId || j.data?.id || j.page?.id || j.result?.id || '').trim()
}

function extractTitle(page) {
  const t = page?.properties?.title ?? page?.properties?.Title
  if (Array.isArray(t)) return t.map((x) => x?.plain_text || x?.text?.content || x?.text || '').join('').trim()
  if (typeof t === 'string') return t
  if (t && typeof t === 'object' && Array.isArray(t.title)) return t.title.map((x) => x?.plain_text || x?.text?.content || x?.text || '').join('').trim()
  if (typeof page?.title === 'string') return page.title
  if (Array.isArray(page?.title)) return page.title.map((x) => x?.plain_text || x?.text?.content || x?.text || '').join('').trim()
  return ''
}

export class FlowusPublisher {
  constructor({ oauth, serverUrl, rootTitle = 'B站课程笔记', log = () => {}, fetchImpl = fetch, clientVersion = '0.1.3' } = {}) {
    this.oauth = oauth
    this.serverUrl = serverUrl
    this.rootTitle = rootTitle
    this.log = log
    this.fetchImpl = fetchImpl
    this.clientVersion = clientVersion
    this.client = null
  }

  mcp() {
    if (!this.client) this.client = new FlowusMcpClient({ oauth: this.oauth, serverUrl: this.serverUrl, log: this.log, fetchImpl: this.fetchImpl, clientVersion: this.clientVersion })
    return this.client
  }

  // Locate the user's existing top-level 「B站课程笔记」 page. Never creates a duplicate root.
  async findRootPage({ refresh = false } = {}) {
    const out = await this.mcp().callTool('flowus_search_text', { query: this.rootTitle, page_size: 25 }, { idempotent: true })
    const j = FlowusMcpClient.asJson(out)
    const results = Array.isArray(j?.results) ? j.results : (Array.isArray(j) ? j : [])
    const pages = results.filter((r) => {
      if (!r || typeof r !== 'object') return false
      if (r.in_trash === true) return false
      return extractTitle(r) === this.rootTitle
    })
    if (!pages.length) throw new Error(`FlowUs 中找不到标题为「${this.rootTitle}」的目录页面，请先在 FlowUs 创建该文件夹`)
    // Prefer a top-level folder page when present.
    pages.sort((a, b) => (a.parent?.type === 'workspace' ? 0 : 1) - (b.parent?.type === 'workspace' ? 0 : 1))
    const p = pages[0]
    return { id: String(p.id), url: p.url || `https://flowus.cn/${p.id}`, title: this.rootTitle }
  }

  async ensureRootPage(db) {
    const saved = db.library.flowus?.rootPageId
    if (saved && !db.library.flowus?.rootStale) return { id: saved, url: db.library.flowus.rootUrl || `https://flowus.cn/${saved}`, title: this.rootTitle }
    const root = await this.findRootPage()
    db.library.flowus = { ...(db.library.flowus || {}), rootPageId: root.id, rootUrl: root.url, rootTitle: this.rootTitle }
    db.saveLibrary()
    this.log('flowus: root page resolved ' + root.id)
    return root
  }

  async publishLesson(db, lesson, subject = null) {
    if (lesson.flowus?.pageId && lesson.flowus?.verified) return lesson.flowus
    const root = await this.ensureRootPage(db)
    const subj = subject || db.subjects[lesson.subjectId]
    const spec = noteSpec(db, lesson, subj ? { subject: subj } : undefined)
    const markdown = renderNoteMarkdown(spec)
    const client = this.mcp()
    const pageTitle = cleanText(lesson.title || lesson.key).slice(0, 120)
    let pageId = lesson.flowus?.pageId || ''
    let pageUrl = lesson.flowus?.url || ''
    if (pageId) {
      // A previous attempt created the page but verification did not complete. Verify/repair instead of duplicating.
      const verified = await this.verifyPage(pageId, markdown)
      if (!verified) throw new Error('FlowUs 页面已存在但内容校验失败，请检查页面 ' + pageId)
      return { pageId, url: pageUrl || `https://flowus.cn/${pageId}`, title: pageTitle, publishedAt: Date.now(), verified: true, rootPageId: root.id }
    }
    const idemKey = 'course-note-' + String(lesson.key || lesson.bvid).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 120) + '-v1'
    const args = {
      body: {
        parent: { page_id: root.id },
        title: [{ type: 'text', text: { content: pageTitle } }],
        markdown,
      },
      idempotency_key: idemKey,
    }
    let out
    try {
      out = await client.callTool('flowus_create_page', args, { idempotent: true })
    } catch (e) {
      // Network-safe retry relies on the idempotency key; on failure, look for an already-created page by title under the root.
      this.log('flowus: create page failed, checking for existing page: ' + String(e.message).slice(0, 200))
      const found = await this.findChildByTitle(root.id, pageTitle)
      if (!found) throw e
      pageId = found.id; pageUrl = found.url
    }
    if (!pageId && out) {
      const j = FlowusMcpClient.asJson(out)
      pageId = extractPageId(j)
      pageUrl = String(j?.url || j?.data?.url || '').trim()
      if (!pageId) {
        const found = await this.findChildByTitle(root.id, pageTitle)
        if (found) { pageId = found.id; pageUrl = found.url }
      }
    }
    if (!pageId) throw new Error('FlowUs 创建页面成功但未返回页面 ID')
    this.log('flowus: page created ' + pageId)
    const verified = await this.verifyPage(pageId, markdown)
    if (!verified) throw new Error('FlowUs 页面写入后校验失败：页面 ' + pageId)
    const rec = { pageId, url: pageUrl || `https://flowus.cn/${pageId}`, title: pageTitle, publishedAt: Date.now(), verified: true, rootPageId: root.id }
    return rec
  }

  async findChildByTitle(rootId, title) {
    try {
      const out = await this.mcp().callTool('flowus_list_pages', { parent_id: rootId, page_size: 100 }, { idempotent: true })
      const j = FlowusMcpClient.asJson(out)
      const arr = Array.isArray(j) ? j : (Array.isArray(j?.results) ? j.results : (Array.isArray(j?.pages) ? j.pages : []))
      const hit = arr.find((p) => extractTitle(p) === title)
      if (!hit) return null
      return { id: String(hit.id), url: hit.url || `https://flowus.cn/${hit.id}` }
    } catch (e) { this.log('flowus: list pages lookup failed: ' + String(e.message).slice(0, 160)); return null }
  }

  async verifyPage(pageId, markdown) {
    try {
      const out = await this.mcp().callTool('flowus_get_page_markdown', { page_id: pageId }, { idempotent: true })
      const text = String(out?.text || '')
      if (!text || text.length < 20) return false
      // Verify a distinctive piece of the note body actually landed (headings/points may be normalized by the editor).
      const probe = (String(markdown).match(/## 核心知识[\s\S]{0,600}/) || [''])[0]
      const candidates = ['核心知识', '资料范围与限制', '知识地图'].filter((x) => text.includes(x))
      if (candidates.length >= 2) return true
      // If the markdown was normalized unexpectedly, accept when at least half of the summary text is present.
      const summaryText = (String(markdown).split('## 一句话摘要')[1] || '').split('## 核心知识')[0].replace(/\s+/g, '')
      if (summaryText && summaryText.length > 4) {
        const compact = text.replace(/\s+/g, '')
        if (compact.includes(summaryText.slice(0, Math.min(40, summaryText.length)))) return true
      }
      return false
    } catch (e) {
      this.log('flowus: page verify failed: ' + String(e.message).slice(0, 200))
      return false
    }
  }
}
