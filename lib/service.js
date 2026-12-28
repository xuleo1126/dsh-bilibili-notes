import { createHash } from 'node:crypto'
import { StableVideoWatcher, parseBilibiliVideoUrl } from './watcher.js'
import { cleanError, readJson } from './util.js';
import { prefilterMetadata } from './ai.js'
import { existsSync } from 'node:fs'

export function normalizeSubjectName(s) {
  return String(s || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
}
export function subjectDirName(name, used = new Set()) {
  let base = String(name || '未分类').replace(/[\\/:*?"<>|]/g, '_').replace(/[. ]+$/g, '').trim().slice(0, 60) || '未分类'
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(base)) base = '_' + base
  let d = base, i = 2
  while (used.has(d.toLowerCase())) d = `${base} (${i++})`
  used.add(d.toLowerCase()); return d
}

export class CourseNotesService {
  constructor({ config, db, observer, fetchMeta, collectScreening, collectEvidence, classify, summarize, builder, deliverer, flowus = null, now = () => Date.now(), log = () => {}, autoSchedule = true }) {
    this.config = config; this.db = db; this.observer = observer
    this.fetchMeta = fetchMeta; this.collectEvidence = collectEvidence; this.classify = classify; this.summarize = summarize
    this.collectScreening = collectScreening || null
    this.flowus = flowus
    this.builder = builder; this.deliverer = deliverer; this.now = now; this.log = log; this.autoSchedule = autoSchedule
    this.enabled = config.enabled !== false
    this._running = false; this._stopped = false; this._pollTimer = null; this._wakeTimer = null
    this.lastObservation = null; this.lastObserveError = ''; this.lastPollAt = 0
    this.watcher = new StableVideoWatcher({ stablePolls: config.stablePolls || 2, isKnown: (k) => Object.hasOwn(this.db.state.seen, k) })
  }

  start() {
    this._stopped = false
    if (this.autoSchedule && !this._pollTimer) {
      this._pollTimer = setInterval(() => { this.pollOnce().catch((e) => this.log('poll error ' + cleanError(e))) }, this.config.pollIntervalMs || 8000)
      if (typeof this._pollTimer.unref === 'function') this._pollTimer.unref()
    }
    this.kick(); return this
  }
  stop() {
    this._stopped = true
    if (this._pollTimer) clearInterval(this._pollTimer); this._pollTimer = null
    if (this._wakeTimer) clearTimeout(this._wakeTimer); this._wakeTimer = null
  }
  setEnabled(v) { this.enabled = !!v; if (!v) this.watcher.reset(); return this.enabled }
  resetWatcher() { this.watcher.reset() }

  async pollOnce() {
    if (!this.enabled || !this.config.enabled) return
    this.lastPollAt = this.now()
    let obs = null
    try { obs = await this.observer.observe() } catch (e) { this.lastObserveError = cleanError(e) }
    if (obs) { this.lastObservation = { ...obs, observedAt: this.now(), supported: !!parseBilibiliVideoUrl(obs.url) } }
    else this.lastObservation = { observedAt: this.now(), supported: false, title: '', url: '', proc: '' }
    const confirmed = this.watcher.observe(obs)
    if (confirmed) this.accept(confirmed)
    await this.drain()
  }

  async checkUrl(url, title = '') {
    const ident = parseBilibiliVideoUrl(url)
    if (!ident) throw new Error('只支持标准 B 站视频页URL（bilibili.com/video/BV…）')
    const key = `${ident.bvid}:p${ident.page}`
    this.lastObservation = { url: ident.url, title: title || '', proc: 'manual', observedAt: this.now(), supported: true }
    if (!Object.hasOwn(this.db.state.seen, key)) this.accept({ ...ident, key, title: title || '' })
    await this.drain()
  }

  accept(ident) {
    if (!ident || Object.hasOwn(this.db.state.seen, ident.key)) return false
    const t = this.now()
    this.db.state.seen[ident.key] = { key: ident.key, bvid: ident.bvid, page: ident.page, title: ident.title || '', url: ident.url, status: 'queued', stage: '等待整理', failCount: 0, attempts: 0, nextAttemptAt: t, createdAt: t, updatedAt: t }
    this.db.saveState(); this.log('accepted ' + ident.key) ; return true
  }

  kick() { if (!this.enabled) return; if (this._running) return; this.drain().catch((e) => this.log('drain error ' + cleanError(e))) }
  scheduleWake() {
    if (!this.autoSchedule) return
    if (this._wakeTimer) { clearTimeout(this._wakeTimer); this._wakeTimer = null }
    if (this._stopped) return
    const t = this.now(); let next = Infinity
    for (const r of Object.values(this.db.state.seen)) if ((r.status === 'queued' || r.status === 'retry_wait') && Number(r.nextAttemptAt || 0) > t) next = Math.min(next, Number(r.nextAttemptAt))
    if (next === Infinity) return
    this._wakeTimer = setTimeout(() => { this._wakeTimer = null; this.kick() }, Math.max(50, Math.min(2147480000, next - t + 20)))
    if (typeof this._wakeTimer.unref === 'function') this._wakeTimer.unref()
  }

  async drain() {
    if (this._running || this._stopped) return
    this._running = true
    try {
      while (!this._stopped) {
        const t = this.now()
        const due = Object.values(this.db.state.seen).find((r) => (r.status === 'queued' || r.status === 'retry_wait') && Number(r.nextAttemptAt || 0) <= t)
        if (!due) break
        await this.process(due.key)
      }
    } finally { this._running = false; this.scheduleWake() }
  }

  resolveSubject(cls, meta) {
    const now = this.now()
    if (cls.existingSubjectId && this.db.subjects[cls.existingSubjectId]) {
      const s = this.db.subjects[cls.existingSubjectId]
      this.addSubjectKeywords(s, [...(cls.keywords || []), ...(meta.tags || [])], now)
      return s
    }
    const proposed = String(cls.newSubjectName || '').trim()
    if (!proposed) throw new Error('分类结果没有可用学科')
    const canonical = [...Object.values(this.db.subjects)].find((s) => normalizeSubjectName(s.name) === normalizeSubjectName(proposed) || (s.aliases || []).some((a) => normalizeSubjectName(a) === normalizeSubjectName(proposed)))
    if (canonical) { if (canonical.name !== proposed && !(canonical.aliases || []).includes(proposed)) canonical.aliases = [...(canonical.aliases || []), proposed].slice(-20); this.addSubjectKeywords(canonical, [...(cls.keywords || []), ...(meta.tags || [])], now); return canonical }
    const id = 'sub-' + createHash('sha1').update(normalizeSubjectName(proposed)).digest('hex').slice(0, 10)
    if (this.db.subjects[id]) return this.db.subjects[id]
    const used = new Set(Object.values(this.db.subjects).map((s) => String(s.dirName).toLowerCase()))
    const subject = { id, name: proposed, aliases: [], keywords: [...new Set([...(cls.keywords || []), ...(meta.tags || [])])].slice(0, 20), createdAt: now, updatedAt: now, dirName: subjectDirName(proposed, used), lessonKeys: [] }
    this.db.subjects[id] = subject; this.log('new subject ' + id + ' ' + proposed); return subject
  }
  addSubjectKeywords(subject, words, now) {
    const seen = new Set([...(subject.keywords || [])].map(normalizeSubjectName)); const next = [...(subject.keywords || [])]
    for (const w of words) { const k = String(w || '').trim(); if (!k || seen.has(normalizeSubjectName(k))) continue; seen.add(normalizeSubjectName(k)); next.push(k); if (next.length >= 40) break }
    subject.keywords = next; subject.updatedAt = now
  }

  async classifyAndCollect(meta) {
    const cls = await this.classify(meta, this.db.subjects)
    if (!cls.isCourse) return { cls, evidence: null }
    const evidence = await this.collectEvidence(meta)
    return { cls, evidence }
  }

  async process(key) {
    const rec = this.db.state.seen[key]; if (!rec) return
    rec.status = 'processing'; rec.stage = '读取视频信息'; rec.attempts = (rec.attempts || 0) + 1; rec.updatedAt = this.now(); this.db.saveState()
    try {
      let lesson = this.db.lessons[key]
      if (!lesson) {
        const meta = await this.fetchMeta({ bvid: rec.bvid, page: rec.page, key, url: rec.url })
        rec.title = meta.title; rec.url = meta.url; rec.stage = '判断学科与课程'; rec.updatedAt = this.now(); this.db.saveState()
        // Option C, stage 1: conservative metadata prefilter.
        const pre = prefilterMetadata(meta, this.config)
        if (pre.decision === 'reject') {
          rec.status = 'ignored'; rec.stage = '非课程内容，已忽略'; rec.nextAttemptAt = 0
          rec.classifyReason = pre.reason; rec.classifyStage = 'prefilter'; rec.updatedAt = this.now()
          this.db.saveState(); this.log('ignored ' + key + ' prefilter: ' + pre.reason); return
        }
        // Option C, stage 2: pull an opening subtitle/ASR sample and let the model verify with real content.
        rec.stage = '复核讲解内容判断是否课程'; rec.updatedAt = this.now(); this.db.saveState()
        let sample = null
        try { if (this.collectScreening) sample = await this.collectScreening(meta) } catch (e) { this.log('screening sample error ' + cleanError(e)) }
        const cls = await this.classify(meta, this.db.subjects, sample)
        const confidence = Number.isFinite(Number(cls.confidence)) ? Math.max(0, Math.min(1, Number(cls.confidence))) : 0.5
        const minConfidence = Number(this.config.minClassifyConfidence ?? 0.6)
        rec.classifyConfidence = confidence; rec.classifyReason = cls.reason || ''; rec.classifySampleSource = sample?.source || 'none'; rec.classifyStage = 'content-review'
        if (!cls.isCourse || confidence < minConfidence) {
          rec.status = 'ignored'; rec.nextAttemptAt = 0; rec.updatedAt = this.now()
          rec.stage = !cls.isCourse ? '非课程内容，已忽略' : `课程判断置信度不足（${confidence.toFixed(2)}），已忽略`
          this.db.saveState(); this.log('ignored ' + key + ' ' + rec.stage + ' :: ' + (rec.classifyReason || '')); return
        }
        rec.stage = '抓取讲解与观众内容'; rec.updatedAt = this.now(); this.db.saveState()
        let evidence = existsSync(this.db.evidencePath(key)) ? readJson(this.db.evidencePath(key), null) : null
        if (!evidence) { evidence = await this.collectEvidence(meta); this.db.saveEvidence(key, evidence) }
        rec.stage = '生成知识总结'; rec.updatedAt = this.now(); this.db.saveState()
        const analysis = await this.summarize(meta, evidence)
        const subject = this.resolveSubject(cls, meta)
        const t = this.now()
        lesson = { key, bvid: meta.bvid, page: meta.page, url: meta.url, title: meta.title, subjectId: subject.id, createdAt: t, updatedAt: t,
          owner: meta.owner, tname: meta.tname, duration: meta.duration, tags: meta.tags || [], summary: analysis.summary, chapters: analysis.chapters, discussion: analysis.discussion, limitations: analysis.limitations, coverage: evidence.coverage, warnings: evidence.warnings || [], docs: null }
        this.db.lessons[key] = lesson; if (!subject.lessonKeys.includes(key)) subject.lessonKeys.push(key); subject.updatedAt = t; rec.subjectId = subject.id; rec.title = meta.title
        this.db.save(); this.log('summarized ' + key + ' -> ' + subject.name)
      }
      if (!lesson.docs) {
        rec.stage = '生成 Word 文档'; rec.updatedAt = this.now(); this.db.saveState()
        const docs = await this.builder.renderLesson(this.db, key)
        lesson.docs = docs; lesson.updatedAt = this.now(); this.db.save(); this.log('rendered ' + key)
      }
      // Publish the note into FlowUs as one page under 「B站课程笔记」. Local Word stays as the only local copy.
      if (this.flowus && this.config.flowusEnabled !== false && !lesson.flowus?.verified) {
        rec.stage = '写入 FlowUs'; rec.updatedAt = this.now(); this.db.saveState()
        const pub = await this.flowus.publishLesson(this.db, lesson, this.db.subjects[lesson.subjectId])
        lesson.flowus = pub; lesson.updatedAt = this.now(); this.db.save(); this.log('flowus published ' + key + ' page=' + pub.pageId)
      }
      if (this.config.autoDeliver === false) {
        rec.status = 'ready'; rec.stage = 'Word 已生成（自动投递已关闭）'; rec.updatedAt = this.now(); rec.nextAttemptAt = 0; this.db.saveState(); return
      }
      rec.stage = '投递到新会话'; rec.updatedAt = this.now(); this.db.saveState()
      const delivery = await this.deliverer.deliver(lesson, this.db.subjects[lesson.subjectId], () => this.db.saveLibrary())
      lesson.delivery = { ...(lesson.delivery || {}), ...delivery, status: 'delivered', deliveredAt: this.now() }
      rec.status = 'delivered'; rec.stage = '已投递到新会话'; rec.deliveredAt = this.now(); rec.nextAttemptAt = 0; rec.failCount = 0; rec.lastError = ''; rec.updatedAt = this.now(); this.db.save()
      this.log('delivered ' + key + ' session=' + (delivery.sessionId || ''))
    } catch (e) {
      const msg = cleanError(e); const t = this.now(); rec.failCount = (rec.failCount || 0) + 1; rec.lastError = msg; rec.updatedAt = t
      const max = Number(this.config.maxAttempts || 4)
      if (rec.failCount >= max) { rec.status = 'needs_attention'; rec.stage = '多次失败，等待手动重试'; rec.nextAttemptAt = 0 }
      else { rec.status = 'retry_wait'; rec.nextAttemptAt = t + Number(this.config.retryBaseMs || 60000) * Math.pow(2, Math.max(0, rec.failCount - 1)) }
      try { this.db.save() } catch {}
      this.log('failed ' + key + ' attempt=' + rec.failCount + ' ' + msg)
    }
  }

  retry(key) {
    const rec = this.db.state.seen[key]; if (!rec) return false
    if (rec.status === 'delivered' || rec.status === 'ignored' || rec.status === 'processing' || rec.status === 'queued') return false
    rec.status = 'queued'; rec.failCount = 0; rec.lastError = ''; rec.stage = '等待重试'; rec.nextAttemptAt = this.now(); rec.updatedAt = this.now(); this.db.saveState(); this.kick(); return true
  }
  retryAllFailed() { let n = 0; for (const [key, rec] of Object.entries(this.db.state.seen)) if (rec.status === 'needs_attention' || rec.status === 'retry_wait') { if (this.retry(key)) n++ } return n }
  status() {
    const subjects = Object.values(this.db.subjects).map((s) => ({ id: s.id, name: s.name, lessons: s.lessonKeys.length }))
    const rows = Object.values(this.db.state.seen).sort((a,b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    return { enabled: this.enabled, polling: this.enabled && !!this._pollTimer, running: this._running, lastObservation: this.lastObservation, lastPollAt: this.lastPollAt, lastObserveError: this.lastObserveError, subjects, totalLessons: Object.keys(this.db.lessons).length, recent: rows.slice(0, 12).map((r) => ({ key:r.key,title:r.title,status:r.status,stage:r.stage,failCount:r.failCount||0,lastError:r.lastError||'',classifyReason:r.classifyReason||'',classifyConfidence:r.classifyConfidence??null,flowusUrl:this.db.lessons[r.key]?.flowus?.url||null,sessionId:this.db.lessons[r.key]?.delivery?.sessionId||null })) }
  }
}
