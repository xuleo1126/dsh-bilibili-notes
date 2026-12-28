#!/usr/bin/env node
// Backfill existing lessons from 课程笔记/.course-notes/library.json into FlowUs as one page each.
// Usage: node scripts/backfill-flowus.mjs [--output <课程笔记 dir>] [--root "B站课程笔记"] [--limit N] [--key BV...:p1] [--dry-run]
import { join, resolve } from 'node:path'
import { NotesDb } from '../lib/state.js'
import { FlowusOAuth, DEFAULT_FLOWUS_SERVER_URL, flowusStatePath } from '../lib/flowus-auth.js'
import { FlowusPublisher } from '../lib/flowus-notes.js'

const argv = process.argv.slice(2)
const arg = (name, dflt = '') => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt }
const has = (name) => argv.includes(name)
const outputDir = resolve(arg('--output', join(process.cwd(), '课程笔记')))
const rootTitle = arg('--root', 'B站课程笔记')
const limit = Number(arg('--limit', '0')) || 0
const onlyKey = arg('--key', '')
const dryRun = has('--dry-run')
const log = (m) => console.log('[backfill] ' + m)

const oauth = new FlowusOAuth({ serverUrl: process.env.FLOWUS_SERVER_URL || DEFAULT_FLOWUS_SERVER_URL, statePath: flowusStatePath(), log })
const st = oauth.status()
if (!st.authorized) {
  console.error('FlowUs 尚未授权。请先运行 node scripts/flowus-auth.mjs 或仅在运行中的 DSH 设置页点击“连接 FlowUs”。')
  process.exit(2)
}
log('oauth ok, expiresAt=' + (st.expiresAt || 'unknown'))

const db = new NotesDb(join(outputDir, '.course-notes'))
const lessons = Object.values(db.lessons).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
let todo = lessons.filter((l) => !l.flowus?.verified && l.docs?.note)
if (onlyKey) todo = todo.filter((l) => l.key === onlyKey)
if (limit > 0) todo = todo.slice(0, limit)
log(`library lessons=${lessons.length}, to publish=${todo.length}`)
if (dryRun) {
  for (const l of todo) console.log(l.key + '\t' + l.title)
  process.exit(0)
}

const publisher = new FlowusPublisher({ oauth, serverUrl: oauth.serverUrl, rootTitle, log })
let ok = 0, failed = 0
for (const lesson of todo) {
  try {
    const rec = await publisher.publishLesson(db, lesson)
    lesson.flowus = rec; lesson.updatedAt = Date.now()
    db.saveLibrary()
    ok++
    console.log(`OK\t${lesson.key}\t${rec.pageId}\t${rec.url}\t${lesson.title}`)
  } catch (e) {
    // Never log token material; only a short, sanitized message.
    failed++
    console.error(`FAIL\t${lesson.key}\t${String(e?.message || e).replace(/\s+/g, ' ').slice(0, 300)}\t${lesson.title}`)
  }
}
console.log(`DONE ok=${ok} failed=${failed}`)
process.exitCode = failed ? 1 : 0
