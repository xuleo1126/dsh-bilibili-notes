import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { parseBilibiliVideoUrl, StableVideoWatcher, lessonKey } from '../lib/watcher.js'
import { NotesDb } from '../lib/state.js'
import { CourseNotesService, normalizeSubjectName } from '../lib/service.js'
import { parseModelJson, classifyCourse, summarizeCourse, prefilterMetadata } from '../lib/ai.js'
import { renderNoteMarkdown, FlowusPublisher } from '../lib/flowus-notes.js'
import { noteRel, DocBuilder } from '../lib/docs.js'
import { makePkce } from '../lib/flowus-auth.js'
import { UpdateChecker, compareVersions, parseVersion } from '../lib/update-check.js'

const url1 = 'https://www.bilibili.com/video/BV1REx46NEc4/?spm_id_from=333.1&p=1'
const url2 = 'https://www.bilibili.com/video/BV1REx46NEc4/?p=2'
const url3 = 'https://www.bilibili.com/video/BV1aaaaaaaaa/?p=1'
const url4 = 'https://www.bilibili.com/video/BV1bbbbbbbbb/?p=1'

test('parses exact Bilibili video identity and part', () => {
  const a = parseBilibiliVideoUrl(url1); assert.deepEqual(a, { bvid: 'BV1REx46NEc4', page: 1, url: 'https://www.bilibili.com/video/BV1REx46NEc4/?p=1' })
  assert.equal(parseBilibiliVideoUrl(url2).page, 2)
  assert.equal(parseBilibiliVideoUrl('https://www.bilibili.com/video/BV1REx46NEc4/?p=bad').page, 1)
  assert.equal(parseBilibiliVideoUrl('https://www.bilibili.com/bangumi/play/ep1'), null)
  assert.equal(parseBilibiliVideoUrl('https://www.youtube.com/watch?v=x'), null)
  assert.equal(parseBilibiliVideoUrl('https://evil.example/bilibili.com/video/BV1REx46NEc4'), null)
})

test('stable polling debounces a new key and stays silent for known keys and interruptions', () => {
  let known = new Set(); const w = new StableVideoWatcher({ stablePolls: 2, isKnown: (k) => known.has(k) })
  const snap = { url: url1, title: 'A' }
  assert.equal(w.observe(snap), null)
  assert.ok(w.observe(snap)?.key)
  known.add(lessonKey(parseBilibiliVideoUrl(url1))); assert.equal(w.observe(snap), null)
  const w2 = new StableVideoWatcher({ stablePolls: 2 }); assert.equal(w2.observe({url:url1}), null); assert.equal(w2.observe(null), null); assert.equal(w2.observe({url:url1}), null); assert.ok(w2.observe({url:url1}))
  const w3 = new StableVideoWatcher({ stablePolls: 2 }); assert.equal(w3.observe({url:url1}), null); assert.equal(w3.observe({url:url2}), null); assert.ok(w3.observe({url:url2}))
})

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'course-notes-test-')); let t = 100000
  const config = { enabled: true, workspaceDir: dir, outputDir: join(dir, 'out'), pollIntervalMs: 1, stablePolls: 2, autoDeliver: true, maxAttempts: 3, retryBaseMs: 10 }
  const db = new NotesDb(join(config.outputDir, '.course-notes'))
  let snapshot = null; let failSummaryAt = -1; let failBuildAt = -1; let classifyMode = 'new'
  const calls = { classify: 0, screen: 0, collect: 0, summarize: 0, build: 0, flowus: 0, deliver: 0 }
  const observer = { async observe() { return snapshot } }
  const fetchMeta = async (ident) => ({ bvid: ident.bvid, page: ident.page, cid: 1, aid: 1, title: ident.bvid === 'BV1aaaaaaaaa' ? '机器学习第一课' : ident.bvid === 'BV1bbbbbbbbb' ? '英语语法第一课' : ident.bvid === 'BV1ccccc' ? '' : '课程 ' + ident.bvid, seriesTitle: '', part: '', desc: '简介', tags: ['教学'], tname: '知识', owner: '老师', duration: 600, url: ident.url, warnings: [] })
  const collectEvidence = async (meta) => { calls.collect++; return { capturedAt: t, metadata: meta, transcript: { source: 'asr', segments: [{from:0,to:4,text:'这是讲解。'}], note: 'fake' }, danmaku:[{time:1,text:'学到了',count:1}], comments:[{like:3,text:'很清楚'}], warnings:[], coverage:{transcriptSource:'asr',transcriptChars:6,transcriptSegments:1,danmakuCount:1,commentCount:1} } }
  const collectScreening = async () => { calls.screen++; return { source: 'captions', segments: [{ from: 0, to: 12, text: '今天我们系统讲解机器学习的基本概念。' }], comments: [{ like: 5, text: '讲得很清楚' }], warnings: [] } }
  const classify = async (meta) => { calls.classify++; if (classifyMode === 'ignore') return { isCourse: false, confidence: 0.9, reason: '娱乐视频' }; if (classifyMode === 'low') return { isCourse: true, confidence: 0.4, reason: '不确定', existingSubjectId: null, newSubjectName: '其他', keywords: [] }; if (meta.bvid === 'BV1bbbbbbbbb') return { isCourse: true, confidence: 0.95, existingSubjectId: null, newSubjectName: '英语', keywords: ['语法'] }; if (meta.bvid === 'BV1aaaaaaaaa') return { isCourse: true, confidence: 0.95, existingSubjectId: null, newSubjectName: '机器学习', keywords: ['模型'] }; if (meta.bvid === 'BV1REx46NEc4') return { isCourse: true, confidence: 0.95, existingSubjectId: null, newSubjectName: '计算机', keywords: ['工具'] }; return { isCourse: true, confidence: 0.95, existingSubjectId: null, newSubjectName: '其他', keywords: ['继续'] } }
  const summarize = async () => { calls.summarize++; if (failSummaryAt-- === 0) throw new Error('temporary summary failure'); return { summary:'本课讲解了基本概念。', chapters:[{title:'基本概念',points:['要点一','要点二']}], discussion:[{theme:'观众反馈',note:'觉得讲得清楚'}], limitations:[] } }
  const builder = { async renderLesson(database, key) { calls.build++; if (failBuildAt-- === 0) throw new Error('temporary word failure'); const p=join(config.outputDir,'单科笔记（单视频）',key.replace(':','-')); mkdirSync(p,{recursive:true}); writeFileSync(join(p,'知识笔记.docx'),'fake'); return { note:'单科笔记（单视频）/'+key.replace(':','-')+'/知识笔记.docx' } } }
  const flowus = { async publishLesson(database, lesson) { calls.flowus++; return { pageId: 'page-' + lesson.key, url: 'https://flowus.cn/page-' + lesson.key, title: lesson.title, verified: true, publishedAt: t } } }
  const deliverer = { async deliver(lesson) { calls.deliver++; return { sessionId: 'session-test-' + calls.deliver, verified: true } } }
  const log = () => {}
  const svc = new CourseNotesService({ config, db, observer, fetchMeta, collectScreening, collectEvidence, classify, summarize, builder, deliverer, flowus, log, now: () => t, autoSchedule: false })
  return { svc, db, dir, calls, setSnap: (s) => { snapshot=s }, setFail: (which, v) => { if(which==='summary') failSummaryAt=v; if(which==='build') failBuildAt=v }, setClassifyMode: (v) => { classifyMode=v }, advance: (ms) => { t += ms }, cleanup: () => rmSync(dir,{recursive:true,force:true}) }
}

test('confirmed video generates docs once, duplicates are silent, same/new subject updates', async () => {
  const f = fixture()
  try {
    f.setSnap({ url:url1, title:'x' }); await f.svc.pollOnce(); assert.equal(f.calls.classify, 0)
    await f.svc.pollOnce(); assert.equal(f.db.state.seen['BV1REx46NEc4:p1'].status, 'delivered'); assert.equal(f.calls.summarize, 1); assert.equal(f.calls.build, 1); assert.equal(f.calls.flowus, 1); assert.equal(f.calls.deliver, 1); assert.equal(Object.keys(f.db.subjects).length, 1)
    assert.equal(f.calls.screen, 1); assert.ok(f.db.library.lessons['BV1REx46NEc4:p1'].flowus.pageId)
    await f.svc.pollOnce(); await f.svc.pollOnce(); assert.equal(f.calls.classify, 1); assert.equal(f.calls.deliver, 1); assert.equal(f.calls.build, 1)
    f.setSnap({ url:url3, title:'机器学习第一课' }); await f.svc.pollOnce(); await f.svc.pollOnce(); assert.equal(Object.keys(f.db.subjects).length, 2)
    f.setSnap({ url:url4, title:'英语语法第一课' }); await f.svc.pollOnce(); await f.svc.pollOnce(); assert.equal(Object.keys(f.db.subjects).length, 3)
    assert.equal(f.calls.summarize, 3); assert.equal(f.calls.deliver, 3)
  } finally { f.cleanup() }
})

test('non-course video is ignored without docs or delivery', async () => {
  const f = fixture()
  try {
    f.setClassifyMode('ignore'); f.setSnap({ url:url1 }); await f.svc.pollOnce(); await f.svc.pollOnce()
    assert.equal(f.db.state.seen['BV1REx46NEc4:p1'].status, 'ignored'); assert.equal(f.calls.collect, 0); assert.equal(f.calls.screen, 1); assert.equal(f.calls.build, 0); assert.equal(f.calls.flowus, 0); assert.equal(f.calls.deliver, 0); assert.equal(f.db.library.lessons['BV1REx46NEc4:p1'], undefined)
  } finally { f.cleanup() }
})

test('failed summary and document rendering retry without duplicating completed work', async () => {
  const f = fixture()
  try {
    f.setFail('summary', 0); f.setSnap({ url:url1 }); await f.svc.pollOnce(); await f.svc.pollOnce()
    let rec=f.db.state.seen['BV1REx46NEc4:p1']; assert.equal(rec.status,'retry_wait'); assert.equal(rec.failCount,1); assert.equal(f.calls.classify,1)
    f.advance(20); await f.svc.pollOnce(); assert.equal(f.db.state.seen['BV1REx46NEc4:p1'].status,'delivered'); assert.equal(f.calls.summarize,2); assert.equal(f.calls.classify,2)
  } finally { f.cleanup() }
  const g = fixture()
  try {
    g.setFail('build', 0); g.setSnap({ url:url1 }); await g.svc.pollOnce(); await g.svc.pollOnce(); assert.equal(g.db.state.seen['BV1REx46NEc4:p1'].status,'retry_wait'); assert.equal(g.calls.summarize,1); assert.equal(g.calls.build,1)
    g.advance(20); await g.svc.pollOnce(); assert.equal(g.db.state.seen['BV1REx46NEc4:p1'].status,'delivered'); assert.equal(g.calls.summarize,1); assert.equal(g.calls.build,2); assert.equal(g.calls.deliver,1)
  } finally { g.cleanup() }
})

test('AI JSON parsing and classification/summary validation reject bad output and retry', async () => {
  assert.deepEqual(parseModelJson('```json\n {"a":1} \n```'), {a:1})
  let n=0; const classify = await classifyCourse({ meta:{title:'线性代数',tags:['数学'],desc:'课程'}, subjects:{}, llmCall: async () => (++n===1?'oops':'{"isCourse":true,"existingSubjectId":null,"newSubjectName":"数学","keywords":["矩阵"]}') })
  assert.equal(classify.newSubjectName,'数学'); assert.equal(n,2)
  let m=0; const sum = await summarizeCourse({ meta:{title:'t',duration:10,tags:[],desc:''}, evidence:{ transcript:{segments:[]}, danmaku:[], comments:[], warnings:[] }, llmCall: async () => (++m===1?'not json':'{"summary":"摘要","chapters":[{"title":"主题","points":["要点"]}],"discussion":[],"limitations":[]}') })
  assert.equal(sum.chapters.length,1); assert.equal(m,2)
})

test('option C metadata prefilter only rejects obvious non-course candidates', () => {
  assert.equal(prefilterMetadata({ title: '周末搞笑日常', desc: '', tags: [], tname: '娱乐', duration: 600 }).decision, 'reject')
  assert.equal(prefilterMetadata({ title: '十分钟学会做蛋糕', desc: '', tags: ['教程'], tname: '美食', duration: 600 }).decision, 'pass')
  assert.equal(prefilterMetadata({ title: '机器学习第一课', desc: '', tags: ['模型'], tname: '知识', duration: 600 }).decision, 'pass')
  assert.equal(prefilterMetadata({ title: '随手拍', desc: '', tags: [], tname: '生活', duration: 12 }).decision, 'reject')
  assert.equal(prefilterMetadata({ title: '30 秒讲清牛顿定律', desc: '', tags: ['科普'], tname: '知识', duration: 25 }).decision, 'pass')
})

test('option C classifier receives opening subtitle sample and returns confidence', async () => {
  let seen = ''
  const llmCall = async (_system, user) => { seen = user; return '{"isCourse":true,"confidence":0.93,"existingSubjectId":null,"newSubjectName":"计算机","keywords":["机器学习"],"reason":"开场在系统讲解概念"}' }
  const cls = await classifyCourse({
    meta: { title: '看起来很普通的视频', tags: ['工具'], desc: '简介', tname: '知识', duration: 600 },
    subjects: {}, llmCall,
    sample: { source: 'captions', segments: [{ from: 0, to: 15, text: '今天我们系统讲解梯度下降与损失函数。' }], comments: [{ like: 9, text: '终于听懂了' }], warnings: [] },
  })
  assert.equal(cls.isCourse, true); assert.equal(cls.confidence, 0.93); assert.equal(cls.newSubjectName, '计算机')
  assert.ok(seen.includes('梯度下降与损失函数')); assert.ok(seen.includes('screening'))
})

test('option C low-confidence course judgement is ignored without docs', async () => {
  const f = fixture()
  try {
    f.setClassifyMode('low'); f.setSnap({ url: url1 }); await f.svc.pollOnce(); await f.svc.pollOnce()
    const rec = f.db.state.seen['BV1REx46NEc4:p1']
    assert.equal(rec.status, 'ignored'); assert.match(rec.stage, /置信度不足/); assert.equal(rec.classifyConfidence, 0.4)
    assert.equal(f.calls.collect, 0); assert.equal(f.calls.build, 0); assert.equal(f.calls.flowus, 0); assert.equal(f.calls.deliver, 0)
  } finally { f.cleanup() }
})

test('single-video note markdown keeps Word sections and FlowUs page is created once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'course-notes-flowus-'))
  try {
    const db = new NotesDb(join(dir, '.course-notes'))
    db.subjects['sub-1'] = { id: 'sub-1', name: '计算机', keywords: ['工具'], aliases: [], dirName: '计算机', lessonKeys: ['BV1aaaaaaaaa:p1'] }
    const lesson = {
      key: 'BV1aaaaaaaaa:p1', bvid: 'BV1aaaaaaaaa', page: 1, url: 'https://www.bilibili.com/video/BV1aaaaaaaaa/?p=1',
      title: '机器学习第一课', subjectId: 'sub-1', owner: '老师', duration: 600, tname: '知识', tags: ['教学'], page_: 1,
      createdAt: 1000, summary: '本课讲解了梯度下降。', chapters: [{ title: '基本概念', points: ['要点一', '要点二'] }],
      discussion: [{ theme: '观众反馈', note: '觉得讲得清楚' }], limitations: [], coverage: { transcriptSource: 'captions', transcriptSegments: 3, transcriptChars: 30, danmakuCount: 2, commentCount: 1, capturedAt: 1000 },
      warnings: [], docs: { note: '单科笔记（单视频）/BV1aaaaaaaaa-p1/知识笔记.docx' },
    }
    db.lessons[lesson.key] = lesson
    const md = renderNoteMarkdown({
      title: lesson.title, meta: [['学科', '计算机']], summary: lesson.summary, chapters: lesson.chapters, discussion: lesson.discussion,
      coverage: ['讲解正文：B 站字幕'], limitations: [], url: lesson.url, mapRoot: '计算机 · 机器学习第一课', generated: '由B站笔记自动生成',
    })
    for (const section of ['一句话摘要', '核心知识', '知识地图', '弹幕与评论中的关注点', '资料范围与限制', '来源']) assert.ok(md.includes(section), section)
    const calls = []
    const fake = { async callTool(name, args) {
      calls.push({ name, args })
      if (name === 'flowus_search_text') return { text: JSON.stringify({ results: [{ object: 'page', id: 'root-1', url: 'https://flowus.cn/root-1', parent: { type: 'workspace' }, in_trash: false, properties: { title: { type: 'title', title: [{ plain_text: 'B站课程笔记' }] } } }] }) }
      if (name === 'flowus_create_page') return { text: JSON.stringify({ object: 'page', id: 'page-1', url: 'https://flowus.cn/page-1' }) }
      if (name === 'flowus_get_page_markdown') return { text: '# 机器学习第一课\n\n## 一句话摘要\n\n本课讲解了梯度下降。\n\n## 核心知识\n\n- 要点一\n\n## 知识地图\n\n- 基本概念\n\n## 资料范围与限制\n\n- 讲解正文\n' }
      if (name === 'flowus_list_pages') return { text: JSON.stringify({ results: [] }) }
      throw new Error('unexpected tool ' + name)
    } }
    const pub = new FlowusPublisher({ oauth: null, rootTitle: 'B站课程笔记' }); pub.client = fake
    const r1 = await pub.publishLesson(db, lesson)
    assert.equal(r1.pageId, 'page-1'); assert.equal(r1.url, 'https://flowus.cn/page-1'); assert.equal(r1.verified, true)
    assert.equal(db.library.flowus.rootPageId, 'root-1')
    const create = calls.find((c) => c.name === 'flowus_create_page')
    assert.equal(create.args.body.parent.page_id, 'root-1')
    assert.equal(create.args.body.title[0].text.content, '机器学习第一课')
    assert.ok(create.args.body.markdown.includes('## 核心知识'))
    assert.ok(create.args.idempotency_key.includes('BV1aaaaaaaaa-p1'))
    lesson.flowus = r1
    await pub.publishLesson(db, lesson)
    assert.equal(calls.filter((c) => c.name === 'flowus_search_text').length, 1)
    assert.equal(calls.filter((c) => c.name === 'flowus_create_page').length, 1)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('local output builds only the single-video Word note in the new folder', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'course-notes-doc-'))
  try {
    const outputDir = join(dir, 'out')
    const db = new NotesDb(join(outputDir, '.course-notes'))
    db.subjects['sub-1'] = { id: 'sub-1', name: '计算机', keywords: [], aliases: [], dirName: '计算机', lessonKeys: ['BV1aaaaaaaaa:p1'] }
    const lesson = {
      key: 'BV1aaaaaaaaa:p1', bvid: 'BV1aaaaaaaaa', page: 1, url: 'https://www.bilibili.com/video/BV1aaaaaaaaa/?p=1', title: '机器学习第一课', subjectId: 'sub-1',
      owner: '老师', duration: 600, tags: ['教学'], createdAt: 1000, summary: '摘要', chapters: [{ title: '主题', points: ['要点'] }], discussion: [],
      coverage: { transcriptSource: 'none' }, limitations: [], warnings: [],
    }
    db.lessons[lesson.key] = lesson
    assert.equal(noteRel(lesson), '单科笔记（单视频）/BV1aaaaaaaaa-p1/知识笔记.docx')
    const builder = new DocBuilder({ outputDir, python: 'unused', script: 'unused' })
    builder.build = async (_spec, dest) => { mkdirSync(dirname(dest), { recursive: true }); const tmp = dest + '.tmp-os'; writeFileSync(tmp, Buffer.alloc(1200, 1)); return tmp }
    const docs = await builder.renderLesson(db, lesson.key)
    assert.deepEqual(Object.keys(docs), ['note'])
    assert.equal(docs.note, '单科笔记（单视频）/BV1aaaaaaaaa-p1/知识笔记.docx')
    assert.ok(existsSync(join(outputDir, '单科笔记（单视频）', 'BV1aaaaaaaaa-p1', '知识笔记.docx')))
    assert.equal(existsSync(join(outputDir, '学科')), false)
    assert.equal(existsSync(join(outputDir, '课程总览.docx')), false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('OAuth PKCE helper produces verifier and S256 challenge', () => {
  const a = makePkce(), b = makePkce()
  assert.ok(a.verifier.length >= 40); assert.notEqual(a.verifier, b.verifier); assert.notEqual(a.challenge, b.challenge)
  assert.match(a.challenge, /^[A-Za-z0-9_-]{43}$/)
})

test('GitHub update check compares versions and caches until forced', async () => {
  assert.deepEqual(parseVersion('v0.1.2'), [0, 1, 2])
  assert.deepEqual(parseVersion('1.2.3-beta'), [1, 2, 3])
  assert.equal(parseVersion('not-a-version'), null)
  assert.equal(compareVersions('0.1.3', '0.1.2'), 1)
  assert.equal(compareVersions('0.1.2', '0.1.2'), 0)
  assert.equal(compareVersions('0.1.1', '0.1.2'), -1)
  let fetches = 0
  const checker = new UpdateChecker({
    currentVersion: '0.1.2', repo: 'xuleo1126/dsh-bilibili-notes',
    fetchImpl: async (url) => { fetches++; assert.ok(url.startsWith('https://raw.githubusercontent.com/xuleo1126/dsh-bilibili-notes/main/package.json')); return { ok: true, json: async () => ({ version: '0.1.3' }) } },
  })
  const a = await checker.check()
  assert.equal(a.hasUpdate, true); assert.equal(a.latestVersion, '0.1.3'); assert.equal(a.currentVersion, '0.1.2'); assert.equal(a.url, 'https://github.com/xuleo1126/dsh-bilibili-notes')
  const b = await checker.check()
  assert.equal(fetches, 1); assert.equal(b.hasUpdate, true)
  const c = await checker.check({ force: true })
  assert.equal(fetches, 2); assert.equal(c.hasUpdate, true)
  const same = new UpdateChecker({ currentVersion: '0.1.3', fetchImpl: async () => ({ ok: true, json: async () => ({ version: '0.1.3' }) }) })
  assert.equal((await same.check()).hasUpdate, false)
  const failing = new UpdateChecker({ currentVersion: '0.1.2', fetchImpl: async () => { throw new Error('offline') }, gitLatestImpl: async () => { throw new Error('git unavailable') } })
  const f = await failing.check()
  assert.equal(f.hasUpdate, false); assert.match(f.error, /检查更新失败/)
  const viaGit = new UpdateChecker({
    currentVersion: '0.1.2', fetchImpl: async () => ({ ok: false, status: 404 }),
    gitLatestImpl: async () => '0.1.4',
  })
  const g = await viaGit.check()
  assert.equal(g.hasUpdate, true); assert.equal(g.latestVersion, '0.1.4'); assert.equal(g.source, 'git'); assert.equal(g.error, '')
})
