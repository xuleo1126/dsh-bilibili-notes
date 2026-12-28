import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { promisify } from 'node:util'
const execFileP = promisify(execFile)

const SUFFIXES = [' - Google Chrome', ' - Microsoft Edge', ' - Mozilla Firefox', ' - Chromium', ' - Brave']
export function cleanWindowTitle(raw) {
  let t = String(raw || '').trim()
  let again = true
  while (again) {
    again = false
    for (const s of SUFFIXES) if (t.endsWith(s)) { t = t.slice(0, -s.length).trim(); again = true }
  }
  return t
}

export class BrowserObserver {
  constructor({ scriptPath, outPath, timeoutMs = 15000 } = {}) {
    this.scriptPath = scriptPath
    this.outPath = outPath
    this.timeoutMs = timeoutMs
    this.lastError = ''
  }
  async observe() {
    try {
      await execFileP('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.scriptPath, '-OutFile', this.outPath], { timeout: this.timeoutMs, windowsHide: true })
      const r = JSON.parse(readFileSync(this.outPath, 'utf8').replace(/^\uFEFF/, ''))
      this.lastError = r?.error ? String(r.error).slice(0, 300) : ''
      if (!r?.ok || !r.url) return null
      return { url: r.url, title: cleanWindowTitle(r.title), proc: r.proc, at: Date.now() }
    } catch (e) { this.lastError = String(e?.message ?? e).slice(0, 300); return null }
  }
}
