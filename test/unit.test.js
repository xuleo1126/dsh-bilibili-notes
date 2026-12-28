import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseBilibiliVideoUrl, StableVideoWatcher, lessonKey } from '../lib/watcher.js'
import { NotesDb } from '../lib/state.js'
import { CourseNotesService, normalizeSubjectName } from '../lib/service.js'
import { parseModelJson, classifyCourse, summarizeCourse } from '../lib/ai.js'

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
  const calls = { classify: 0, collect: 0, summarize: 0, build: 0, deliver: 0 }
  const observer = { async observe() { return snapshot } }
  const fetchMeta = async (ident) => ({ bvid: ident.bvid, page: ident.page, cid: 1, aid: 1, title: ident.bvid === 'BV1aaaaaaaaa' ? '机器学习第一课' : ident.bvid === 'BV1bbbbbbbbb' ? '英语语法第一课' : ident.bvid === 'BV1ccccc' ? '' : '课程 ' + ident.bvid, seriesTitle: '', part: '', desc: '简介', tags: ['教学'], tname: '知识', owner: '老师', duration: 600, url: ident.url, warnings: [] })
  const collectEvidence = async (meta) => { calls.collect++; return { capturedAt: t, metadata: meta, transcript: { source: 'asr', segments: [{from:0,to:4,text:'这是讲解。'}], note: 'fake' }, danmaku:[{time:1,text:'学到了',count:1}], comments:[{like:3,text:'很清楚'}], warnings:[], coverage:{transcriptSource:'asr',transcriptChars:6,transcriptSegments:1,danmakuCount:1,commentCount:1} } }
  const classify = async (meta) => { calls.classify++; if (classifyMode === 'ignore') return { isCourse: false }; if (meta.bvid === 'BV1bbbbbbbbb') return { isCourse: true, existingSubjectId: null, newSubjectName: '英语', keywords: ['语法'] }; if (meta.bvid === 'BV1aaaaaaaaa') return { isCourse: true, existingSubjectId: null, newSubjectName: '机器学习', keywords: ['模型'] }; if (meta.bvid === 'BV1REx46NEc4') return { isCourse: true, existingSubjectId: null, newSubjectName: '计算机', keywords: ['工具'] }; return { isCourse: true, existingSubjectId: null, newSubjectName: '其他', keywords: ['继续'] } }
  const summarize = async () => { calls.summarize++; if (failSummaryAt-- === 0) throw new Error('temporary summary failure'); return { summary:'本课讲解了基本概念。', chapters:[{title:'基本概念',points:['要点一','要点二']}], discussion:[{theme:'观众反馈',note:'觉得讲得清楚'}], limitations:[] } }
  const builder = { async renderLesson(database, key) { calls.build++; if (failBuildAt-- === 0) throw new Error('temporary word failure'); const p=join(config.outputDir,'单节',key.replace(':','-')); mkdirSync(p,{recursive:true}); writeFileSync(join(p,'知识笔记.docx'),'fake'); const hp=join(config.outputDir,'学科','x'); mkdirSync(hp,{recursive:true}); writeFileSync(join(hp,'学习手册.docx'),'fake'); writeFileSync(join(config.outputDir,'课程总览.docx'),'fake'); return { note:'单节/'+key.replace(':','-')+'/知识笔记.docx', handbook:'学科/x/学习手册.docx', overview:'课程总览.docx' } } }
  const deliverer = { async deliver(lesson) { calls.deliver++; return { sessionId: 'session-test-' + calls.deliver, verified: true } } }
  const log = () => {}
  const svc = new CourseNotesService({ config, db, observer, fetchMeta, collectEvidence, classify, summarize, builder, deliverer, log, now: () => t, autoSchedule: false })
  return { svc, db, dir, calls, setSnap: (s) => { snapshot=s }, setFail: (which, v) => { if(which==='summary') failSummaryAt=v; if(which==='build') failBuildAt=v }, setClassifyMode: (v) => { classifyMode=v }, advance: (ms) => { t += ms }, cleanup: () => rmSync(dir,{recursive:true,force:true}) }
}

test('confirmed video generates docs once, duplicates are silent, same/new subject updates', async () => {
  const f = fixture()
  try {
    f.setSnap({ url:url1, title:'x' }); await f.svc.pollOnce(); assert.equal(f.calls.classify, 0)
    await f.svc.pollOnce(); assert.equal(f.db.state.seen['BV1REx46NEc4:p1'].status, 'delivered'); assert.equal(f.calls.summarize, 1); assert.equal(f.calls.build, 1); assert.equal(f.calls.deliver, 1); assert.equal(Object.keys(f.db.subjects).length, 1)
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
    assert.equal(f.db.state.seen['BV1REx46NEc4:p1'].status, 'ignored'); assert.equal(f.calls.collect, 0); assert.equal(f.calls.build, 0); assert.equal(f.calls.deliver, 0); assert.equal(f.db.library.lessons['BV1REx46NEc4:p1'], undefined)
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
