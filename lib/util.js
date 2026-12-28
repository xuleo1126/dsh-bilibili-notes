import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'

export function ensureDir(p) { if (!existsSync(p)) mkdirSync(p, { recursive: true }) }
export function readJson(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) } catch { return fallback }
}
export function atomicWrite(file, text) {
  ensureDir(dirname(file))
  const tmp = `${file}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}`
  writeFileSync(tmp, text, 'utf8')
  try { renameSync(tmp, file) } catch (e) { try { unlinkSync(tmp) } catch {} throw e }
}
export function atomicWriteJson(file, value) { atomicWrite(file, JSON.stringify(value, null, 2) + '\n') }
export function cleanError(e) { return String(e?.message ?? e).replace(/\s+/g, ' ').slice(0, 800) }
export function nowMs() { return Date.now() }
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export function decodeHtml(s) {
  return String(s || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCodePoint(Number(n)) } catch { return '' } })
}
export function formatDuration(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60
  return h ? `${h}:${String(m).padStart(2,'0')}:${String(ss).padStart(2,'0')}` : `${m}:${String(ss).padStart(2,'0')}`
}
