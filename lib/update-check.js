// Lightweight GitHub update check: compare the local package version with the
// package.json on the repository's main branch. No credentials, no CLI, no auto-install.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const PKG_DIR = join(dirname(fileURLToPath(import.meta.url)), '..')
const execFileP = promisify(execFile)

// Private repositories are not readable through raw.githubusercontent.com.
// Fall back to the local git clone (when present) using the machine's existing
// Git credentials — no token is read, printed or stored by this module.
async function gitLatestVersion({ pkgDir = PKG_DIR, branch = 'main', timeoutMs = 20000 } = {}) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
  const opts = { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env }
  await execFileP('git', ['-C', pkgDir, 'fetch', '--quiet', 'origin', branch], opts)
  const { stdout } = await execFileP('git', ['-C', pkgDir, 'show', 'FETCH_HEAD:package.json'], opts)
  const j = JSON.parse(String(stdout))
  const v = String(j?.version || '').trim()
  if (!parseVersion(v)) throw new Error('远程 package.json 没有有效版本号')
  return v
}

export function readLocalVersion() {
  try {
    const j = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'))
    return typeof j.version === 'string' && j.version.trim() ? j.version.trim() : '0.0.0'
  } catch { return '0.0.0' }
}

export function parseVersion(v) {
  const m = String(v ?? '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

export function compareVersions(a, b) {
  const pa = parseVersion(a), pb = parseVersion(b)
  if (!pa || !pb) return 0
  for (let i = 0; i < 3; i++) { if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1 }
  return 0
}

export class UpdateChecker {
  constructor({
    currentVersion = readLocalVersion(), repo = 'xuleo1126/dsh-bilibili-notes', branch = 'main',
    fetchImpl = fetch, log = () => {}, intervalMs = 6 * 60 * 60 * 1000, timeoutMs = 15000,
    gitFallback = true, gitLatestImpl = null, pkgDir = PKG_DIR,
  } = {}) {
    this.currentVersion = currentVersion
    this.repo = repo
    this.branch = branch
    this.fetchImpl = fetchImpl
    this.log = log
    this.intervalMs = intervalMs
    this.timeoutMs = timeoutMs
    this.gitFallback = gitFallback
    this.gitLatestImpl = gitLatestImpl
    this.pkgDir = pkgDir
    this._inflight = null
    this.state = {
      currentVersion, latestVersion: null, hasUpdate: false, checkedAt: 0, error: '',
      source: '',
      repo, url: `https://github.com/${repo}`,
      rawUrl: `https://raw.githubusercontent.com/${repo}/${branch}/package.json`,
    }
  }

  // `force` bypasses the interval cache (used by the settings page button).
  async check({ force = false } = {}) {
    const now = Date.now()
    if (!force && this.state.checkedAt && now - this.state.checkedAt < this.intervalMs) return this.state
    if (this._inflight) return this._inflight
    this._inflight = (async () => {
      try {
        let latest = ''
        let source = 'github-raw'
        let rawError = null
        try {
          const url = `https://raw.githubusercontent.com/${this.repo}/${this.branch}/package.json?t=${Date.now()}`
          const res = await this.fetchImpl(url, {
            headers: { accept: 'application/json', 'cache-control': 'no-cache', 'user-agent': `dsh-bilibili-notes/${this.currentVersion}` },
            signal: AbortSignal.timeout(this.timeoutMs),
          })
          if (!res.ok) throw new Error('HTTP ' + res.status)
          const j = await res.json()
          latest = String(j?.version || '').trim()
          if (!parseVersion(latest)) throw new Error('远程 package.json 没有有效版本号')
        } catch (e) {
          rawError = e
          if (!this.gitFallback) throw e
          // Repository may be private: ask the local git clone (using its own
          // credential helper) what version origin/<branch> carries.
          try {
            latest = this.gitLatestImpl
              ? await this.gitLatestImpl({ pkgDir: this.pkgDir, branch: this.branch, timeoutMs: this.timeoutMs })
              : await gitLatestVersion({ pkgDir: this.pkgDir, branch: this.branch, timeoutMs: Math.max(this.timeoutMs, 20000) })
            source = 'git'
            if (!parseVersion(latest)) throw new Error('远程 package.json 没有有效版本号')
          } catch (ge) {
            throw new Error(`公开源不可用（${String(rawError?.message || rawError)}）；Git 也未取得远程版本（${String(ge?.message || ge).replace(/\s+/g, ' ').slice(0, 120)}）`)
          }
        }
        const hasUpdate = compareVersions(latest, this.currentVersion) > 0
        this.state = { ...this.state, latestVersion: latest, hasUpdate, checkedAt: Date.now(), error: '', source }
        if (hasUpdate) this.log(`update available: current=${this.currentVersion} latest=${latest}`)
      } catch (e) {
        const msg = String(e?.message || e).replace(/\s+/g, ' ').slice(0, 200)
        this.state = { ...this.state, checkedAt: Date.now(), error: '检查更新失败：' + msg }
        this.log('update check failed: ' + msg)
      } finally { this._inflight = null }
      return this.state
    })()
    return this._inflight
  }
}
