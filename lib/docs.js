import { existsSync, readdirSync, renameSync, writeFileSync, unlinkSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { ensureDir, formatDuration } from './util.js'
const execFileP = promisify(execFile)
const SCRIPT = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'scripts', 'build_docx.py')
const relPosix = (from, to) => relative(from, to).split(sep).join('/')

export function findDocxPython() {
  const candidates = []
  try { for (const rt of readdirSync(join(homedir(), '.dsh', 'dsh-runtimes'))) candidates.push(join(homedir(), '.dsh', 'dsh-runtimes', rt, 'dependencies', 'python', 'python.exe')) } catch {}
  candidates.push('python', 'python3')
  for (const c of candidates) {
    try {
      if (c.includes('python.exe') && !existsSync(c)) continue
      execFileSync(c, ['-c', 'import docx'], { timeout: 6000, windowsHide: true })
      return c
    } catch {}
  }
  return 'python'
}
import { execFileSync } from 'node:child_process'

const dateText = (ts) => new Date(ts || Date.now()).toLocaleString('zh-CN', { hour12: false })
const safe = (s) => String(s || '').replace(/[\\/:*?"<>|]/g, '_').replace(/[. ]+$/g, '').trim()

export function lessonDir(lesson) { return `${lesson.bvid}-p${lesson.page}` }
export function noteRel(lesson) { return `单科笔记（单视频）/${lessonDir(lesson)}/知识笔记.docx` }

function evidenceLines(lesson) {
  const c = lesson.coverage || {}
  const src = c.transcriptSource === 'captions' ? 'B 站字幕' : c.transcriptSource === 'asr' ? '本地语音转写' : '未取得字幕或转写'
  const lines = []
  if (c.transcriptSource === 'none') lines.push('讲解正文：未取得字幕或转写，以下仅依据简介、弹幕、评论等可获取资料，不能覆盖口播内容。')
  else lines.push(`讲解正文：${src}，${c.transcriptSegments || 0} 段，约 ${c.transcriptChars || 0} 字。`)
  lines.push(`观众内容：弹幕样本 ${c.danmakuCount || 0} 条，评论样本 ${c.commentCount || 0} 条；仅作学习反馈，不当课程事实。`)
  lines.push(`视频信息：${lesson.owner || '未知 UP 主'} · ${lesson.tname || '未分区'} · ${formatDuration(lesson.duration)} · 抓取于 ${dateText(c.capturedAt)}。`)
  return lines
}

export function noteSpec(db, lesson, override = {}) {
  const subject = override.subject || db.subjects[lesson.subjectId]
  const kw = (lesson.tags || []).slice(0, 10).join('、') || (subject?.keywords || []).join('、')
  const meta = [
    ['学科', subject?.name || '未分类'], ['UP 主', lesson.owner || '未知'], ['时长 / 分P', `${formatDuration(lesson.duration)} · P${lesson.page}`],
  ]
  if (kw) meta.push(['关键词', kw])
  meta.push(['整理时间', dateText(lesson.createdAt)])
  return {
    kind: 'note', title: lesson.title, subtitle: `${subject?.name || '未分类'} · ${lesson.owner || ''}`, meta, summary: lesson.summary,
    chapters: lesson.chapters, discussion: lesson.discussion || [], coverage: evidenceLines(lesson),
    limitations: [...new Set([...(lesson.limitations || []), ...(lesson.warnings || [])])], url: lesson.url, mapRoot: subject?.name ? `${subject.name} · ${lesson.title}` : lesson.title,
    generated: '由B站笔记自动生成 · 请以原视频和原始资料为准',
  }
}

export class DocBuilder {
  constructor({ outputDir, python = null, script = SCRIPT }) {
    this.outputDir = outputDir; this.python = python || findDocxPython(); this.script = script
  }
  abs(rel) { return join(this.outputDir, rel.split('/').join(sep)) }
  async build(spec, dest) {
    ensureDir(dirname(dest))
    const tmpJson = `${dest}.spec.${process.pid}.${Date.now()}.json`
    const tmpDoc = `${dest}.tmp.${process.pid}.${Date.now()}.docx`
    writeFileSync(tmpJson, JSON.stringify(spec, null, 2), 'utf8')
    try {
      await execFileP(this.python, [this.script, tmpJson, tmpDoc], { timeout: 120000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 })
      if (!existsSync(tmpDoc) || statSync(tmpDoc).size < 1000) throw new Error('Word 转换结果为空')
      return tmpDoc
    } catch (e) {
      try { if (existsSync(tmpDoc)) unlinkSync(tmpDoc) } catch {}
      throw new Error('Word 生成失败：' + String(e.stderr || e.stdout || e.message || e).replace(/\s+/g, ' ').slice(-500))
    } finally { try { unlinkSync(tmpJson) } catch {} }
  }
  async renderLesson(db, key) {
    const lesson = db.lessons[key]; if (!lesson) throw new Error('找不到课程：' + key)
    const subject = db.subjects[lesson.subjectId]; if (!subject) throw new Error('找不到学科')
    const targets = [{ spec: noteSpec(db, lesson), rel: noteRel(lesson) }]
    const built = []
    try {
      for (const t of targets) built.push({ ...t, tmp: await this.build(t.spec, this.abs(t.rel)), final: this.abs(t.rel) })
      for (const x of built) { ensureDir(dirname(x.final)); renameSync(x.tmp, x.final) }
    } finally { for (const x of built) { try { if (existsSync(x.tmp)) unlinkSync(x.tmp) } catch {} } }
    return { note: targets[0].rel }
  }
}
