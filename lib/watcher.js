// Canonical Bilibili video identity and the debounce state machine. Kept pure for tests.

export function parseBilibiliVideoUrl(raw) {
  if (!raw || typeof raw !== 'string') return null
  let u
  try { u = new URL(raw.startsWith('//') ? 'https:' + raw : raw) } catch { return null }
  const host = u.hostname.toLowerCase()
  if (!['bilibili.com', 'www.bilibili.com', 'm.bilibili.com'].includes(host)) return null
  const m = u.pathname.match(/^\/video\/(BV[0-9A-Za-z]{10})(?:\/|$)/i)
  if (!m) return null
  const bvid = m[1]
  const pn = Number(u.searchParams.get('p') || '1')
  const page = Number.isInteger(pn) && pn > 0 && pn <= 9999 ? pn : 1
  return { bvid, page, url: `https://www.bilibili.com/video/${bvid}/?p=${page}` }
}

export function lessonKey(ident) { return `${ident.bvid}:p${ident.page}` }

export class StableVideoWatcher {
  constructor({ stablePolls = 2, isKnown = () => false } = {}) {
    this.stablePolls = Math.max(1, stablePolls)
    this.isKnown = isKnown
    this.candidate = null
  }
  /** @returns {{key:string,bvid:string,page:number,url:string,title:string}|null} when newly confirmed */
  observe(snapshot) {
    const ident = snapshot && parseBilibiliVideoUrl(snapshot.url)
    if (!ident) { this.candidate = null; return null }
    const key = lessonKey(ident)
    if (this.isKnown(key)) { this.candidate = null; return null }
    if (!this.candidate || this.candidate.key !== key) this.candidate = { key, count: 0 }
    this.candidate.count += 1
    if (this.candidate.count < this.stablePolls) return null
    this.candidate = null
    return { ...ident, key, title: snapshot.title || '' }
  }
  reset() { this.candidate = null }
}
