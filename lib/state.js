import { join } from 'node:path'
import { atomicWriteJson, readJson, ensureDir } from './util.js'

export function emptyLibrary() { return { version: 1, subjects: {}, lessons: {}, updatedAt: 0 } }

export class NotesDb {
  constructor(dataDir) {
    this.dataDir = dataDir
    ensureDir(dataDir)
    this.libraryPath = join(dataDir, 'library.json')
    this.statePath = join(dataDir, 'state.json')
    const lib = readJson(this.libraryPath, null)
    this.library = lib && lib.version === 1 && lib.subjects && lib.lessons ? lib : emptyLibrary()
    this.subjects = this.library.subjects
    this.lessons = this.library.lessons
    const st = readJson(this.statePath, null)
    this.state = st && st.version === 1 && st.seen ? st : { version: 1, seen: {}, updatedAt: 0 }
    for (const rec of Object.values(this.state.seen)) {
      if (rec.status === 'processing') { rec.status = 'retry_wait'; rec.nextAttemptAt = Date.now(); rec.stage = '重启后恢复' }
    }
  }
  save() {
    this.library.updatedAt = Date.now()
    this.state.updatedAt = Date.now()
    atomicWriteJson(this.libraryPath, this.library)
    atomicWriteJson(this.statePath, this.state)
  }
  saveState() { this.state.updatedAt = Date.now(); atomicWriteJson(this.statePath, this.state) }
  saveLibrary() { this.library.updatedAt = Date.now(); atomicWriteJson(this.libraryPath, this.library) }
  evidencePath(key) { return join(this.dataDir, 'evidence', key.replace(/[^A-Za-z0-9_-]/g, '_') + '.json') }
  saveEvidence(key, evidence) { atomicWriteJson(this.evidencePath(key), evidence) }
}
