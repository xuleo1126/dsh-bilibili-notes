import { createWriteStream, mkdirSync, rmSync, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { decodeHtml } from './util.js'
const execFileP = promisify(execFile)

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
const BILI_HEADERS = { 'User-Agent': UA, Referer: 'https://www.bilibili.com/', Accept: 'application/json, text/plain, */*' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let buvid3 = ''
let buvidTried = false
async function getBuvid3() {
  if (buvidTried) return buvid3
  buvidTried = true
  try { const r = await fetch('https://api.bilibili.com/x/frontend/finger/spi', { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) }); const j = await r.json(); buvid3 = j?.data?.b_3 || '' } catch {}
  return buvid3
}
export async function biliHttp(url, { json = true, timeoutMs = 20000, attempts = 2, headers = {} } = {}) {
  let last
  for (let i = 0; i < attempts; i++) {
    try {
      const extra = {}
      if (new URL(url).hostname.includes('bilibili.com')) {
        const b = await getBuvid3(); if (b) extra.Cookie = 'buvid3=' + b
      }
      const res = await fetch(url, { headers: { ...BILI_HEADERS, ...extra, ...headers }, signal: AbortSignal.timeout(timeoutMs) })
      if (!res.ok) throw new Error('HTTP ' + res.status + ' @ ' + new URL(url).hostname)
      const text = await res.text()
      return json ? JSON.parse(text) : text
    } catch (e) { last = e; if (i + 1 < attempts) await sleep(900 * (i + 1)) }
  }
  throw last
}
async function api(url, opts) {
  const r = await biliHttp(url, opts)
  if (r?.code !== 0) throw new Error(`Bilibili API ${r?.code ?? 'unknown'}: ${String(r?.message || '').slice(0, 120)}`)
  return r.data
}
const abs = (u) => !u ? '' : (String(u).startsWith('//') ? 'https:' + u : String(u))

export async function fetchCourseMeta(ident) {
  const data = await api('https://api.bilibili.com/x/web-interface/view?bvid=' + encodeURIComponent(ident.bvid))
  const pages = Array.isArray(data.pages) ? data.pages : []
  const p = pages.find((x) => Number(x.page) === ident.page) || (ident.page === 1 && pages[0])
  if (!p) throw new Error(`该视频没有第 ${ident.page} 分P`)
  let tags = []
  const warnings = []
  try { const t = await api('https://api.bilibili.com/x/tag/archive/tags?bvid=' + encodeURIComponent(ident.bvid)); tags = (Array.isArray(t) ? t : []).map((x) => String(x?.tag_name || '').trim()).filter(Boolean) } catch (e) { warnings.push('标签读取失败：' + e.message) }
  const multi = pages.length > 1
  const title = multi && p.part && p.part !== data.title ? `${data.title} · ${p.part}` : String(data.title || '').trim()
  return {
    bvid: ident.bvid, page: ident.page, cid: p.cid, aid: data.aid, title, seriesTitle: data.title, part: p.part || '',
    desc: String(data.desc || '').trim(), tags, tname: data.tname || data.tname_v2 || '', owner: data.owner?.name || '',
    duration: Number(p.duration || data.duration || 0), pubdate: data.pubdate || 0, pages: pages.length,
    url: `https://www.bilibili.com/video/${ident.bvid}/?p=${ident.page}`, warnings,
  }
}

export async function fetchSubtitles(meta) {
  try {
    const d = await api(`https://api.bilibili.com/x/player/v2?bvid=${encodeURIComponent(meta.bvid)}&cid=${meta.cid}`)
    const list = d?.subtitle?.subtitles || []
    if (!list.length) return { source: 'none', segments: [], warning: d?.need_login_subtitle ? '字幕接口要求登录，未使用浏览器 Cookie' : '' }
    const pick = list.find((x) => /^zh|ai-zh/i.test(String(x.lan || ''))) || list[0]
    const url = abs(pick.subtitle_url)
    if (!url) return { source: 'none', segments: [], warning: '字幕地址为空' }
    const host = new URL(url).hostname
    if (!/(^|\.)(hdslb\.com|bilibili\.com|bilivideo\.com|bilivideo\.cn)$/i.test(host)) throw new Error('字幕地址不在 B 站域名内')
    const body = await biliHttp(url, { attempts: 1 })
    const segs = (body?.body || []).map((x) => ({ from: Number(x.from) || 0, to: Number(x.to) || 0, text: String(x.content || '').trim() })).filter((x) => x.text)
    if (!segs.length) return { source: 'none', segments: [], warning: '字幕文件为空' }
    return { source: 'captions', segments: segs, warning: '', note: `B 站字幕 ${pick.lan || ''}` }
  } catch (e) { return { source: 'none', segments: [], warning: '字幕获取失败：' + String(e.message).slice(0,120) } }
}

export async function fetchDanmaku(cid) {
  const xml = await biliHttp('https://comment.bilibili.com/' + cid + '.xml', { json: false, attempts: 2 })
  const all = []
  const re = /<d[^>]*>([\s\S]*?)<\/d>/g
  let m
  while ((m = re.exec(xml)) !== null) {
    const open = m[0].slice(0, m[0].indexOf('>') + 1)
    const pm = open.match(/p="([^"]*)"/)
    const time = Number(String(pm?.[1] || '0').split(',')[0]) || 0
    const text = decodeHtml(m[1]).trim()
    if (!text || (text.startsWith('[') && text.endsWith(']'))) continue
    all.push({ time, text })
  }
  const groups = new Map()
  for (const d of all) { const g = groups.get(d.text) || { ...d, count: 0 }; g.count++; groups.set(d.text, g) }
  const uniq = [...groups.values()]
  const popular = [...uniq].sort((a, b) => b.count - a.count).slice(0, 30)
  const byTime = [...uniq].sort((a, b) => a.time - b.time)
  const picked = new Map()
  for (const x of popular) picked.set(x.text, x)
  const need = Math.max(0, 100 - picked.size)
  for (let i = 0; i < need && byTime.length; i++) { const x = byTime[Math.floor(i * (byTime.length - 1) / Math.max(1, need - 1))]; picked.set(x.text, x) }
  return [...picked.values()].sort((a, b) => a.time - b.time).slice(0, 120)
}
export async function fetchComments(aid) {
  const seen = new Map()
  for (const mode of [3, 2]) {
    try {
      const d = await api(`https://api.bilibili.com/x/v2/reply/main?type=1&oid=${aid}&mode=${mode}&next=0&ps=20`)
      const rows = [...(d?.top_replies || []), ...(d?.replies || [])]
      for (const r of rows) {
        const text = String(r?.content?.message || '').trim()
        if (text && !seen.has(r.rpid)) seen.set(r.rpid, { like: Number(r.like) || 0, text, ctime: r.ctime || 0 })
      }
    } catch {}
  }
  return [...seen.values()].sort((a, b) => b.like - a.like).slice(0, 35)
}

function pickAudio(dash) {
  const arr = Array.isArray(dash?.audio) ? dash.audio.filter((x) => x?.baseUrl || x?.base_url) : []
  if (!arr.length) return []
  arr.sort((a, b) => Number(b.bandwidth || 0) - Number(a.bandwidth || 0))
  const top = arr[0]
  return [top.baseUrl || top.base_url, ...(top.backupUrl || top.backup_url || [])].map(abs).filter(Boolean)
}
async function downloadTo(url, dest, timeoutMs) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/', Range: 'bytes=0-' }, signal: AbortSignal.timeout(timeoutMs) })
  if (!(res.ok || res.status === 206) || !res.body) throw new Error('音频下载 HTTP ' + res.status)
  await pipeline(Readable.fromWeb(res.body), createWriteStream(dest))
  return statSync(dest).size
}

export async function getAudioFile(meta, tempDir, config) {
  const d = await api(`https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(meta.bvid)}&cid=${meta.cid}&fnval=16&qn=64`)
  const urls = pickAudio(d?.dash)
  if (!urls.length) throw new Error('公开播放地址没有音频流')
  mkdirSync(tempDir, { recursive: true })
  const dest = join(tempDir, 'audio.m4s')
  let last
  for (const u of urls) {
    try {
      const host = new URL(u).hostname
      if (!/(^|\.)(bilivideo\.com|bilivideo\.cn|hdslb\.com|bilibili\.com|akamaized\.net)$/i.test(host)) throw new Error('音频地址不在 B 站 CDN 内')
      const size = await downloadTo(u, dest, Number(config.downloadTimeoutMs || 180000))
      if (size > Number(config.asrMaxAudioMb || 250) * 1024 * 1024) throw new Error('音频文件超过上限')
      if (size < 1024) throw new Error('音频文件为空')
      return dest
    } catch (e) { last = e }
  }
  throw last || new Error('音频下载失败')
}

export async function collectEvidence(meta, { config, transcribe, tempDir, saveAudioDebug = false } = {}) {
  const warnings = [...(meta.warnings || [])]
  let subtitle = await fetchSubtitles(meta)
  let transcript = subtitle.source === 'captions' ? { source: 'captions', segments: subtitle.segments, note: subtitle.note || '' } : null
  if (subtitle.warning) warnings.push(subtitle.warning)
  if (!transcript && config.asr !== false) {
    try {
      transcript = await transcribe(meta, { tempDir, saveAudioDebug })
      if (transcript?.warning) warnings.push(transcript.warning)
    } catch (e) { warnings.push('本地转写未完成：' + String(e.message).slice(0, 250)) }
  }
  let danmaku = []
  try { danmaku = await fetchDanmaku(meta.cid) } catch (e) { warnings.push('弹幕读取失败：' + String(e.message).slice(0,120)) }
  const comments = await fetchComments(meta.aid)
  const transcriptSegs = transcript?.segments || []
  const chars = transcriptSegs.reduce((n, s) => n + String(s.text || '').length, 0)
  return {
    capturedAt: Date.now(), metadata: meta, transcript: { source: transcript?.source || 'none', note: transcript?.note || '', segments: transcriptSegs }, danmaku, comments,
    warnings, coverage: { transcriptSource: transcript?.source || 'none', transcriptChars: chars, transcriptSegments: transcriptSegs.length, danmakuCount: danmaku.length, commentCount: comments.length },
  }
}

// Screening evidence for option C: cheap metadata is already in hand; pull either
// public captions or a short opening ASR sample, plus a small comment sample as a
// fallback signal. Only the sample needed to classify is collected here.
export async function fetchScreeningSample(meta, { config = {}, transcribe, tempDir } = {}) {
  const warnings = [...(meta.warnings || [])]
  let source = 'none'; let segments = []; let note = ''
  const subtitle = await fetchSubtitles(meta)
  if (subtitle.source === 'captions' && subtitle.segments?.length) {
    source = 'captions'; segments = subtitle.segments; note = subtitle.note || ''
  } else {
    if (subtitle.warning) warnings.push(subtitle.warning)
    if (config.asr !== false && typeof transcribe === 'function') {
      try {
        const tr = await transcribe(meta, { tempDir, maxSeconds: Number(config.screeningSeconds || 300) })
        if (tr?.segments?.length) { source = tr.source || 'asr'; segments = tr.segments; note = tr.note || '' }
        if (tr?.warning) warnings.push(tr.warning)
      } catch (e) { warnings.push('开场转写未完成：' + String(e?.message || e).slice(0, 200)) }
    }
  }
  const cutoff = Number(config.screeningSeconds || 300)
  let window = segments.filter((s) => Number(s.from) <= cutoff)
  if (!window.length) window = segments.slice(0, 80)
  let comments = []
  try { comments = (await fetchComments(meta.aid)).slice(0, 20) } catch (e) { warnings.push('评论样本读取失败：' + String(e?.message || e).slice(0, 120)) }
  return { source, segments: window, note, comments, warnings }
}
