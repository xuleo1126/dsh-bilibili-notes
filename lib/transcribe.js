import { mkdirSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { getAudioFile } from './bilibili.js'
const execFileP = promisify(execFile)
const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const SCRIPT = join(ROOT, 'scripts', 'transcribe.py')
const CUDA_DIR = join(ROOT, '.deps', 'cuda')

export async function transcribeVideo(meta, { tempDir, config = {}, maxSeconds = 0 } = {}) {
  mkdirSync(tempDir, { recursive: true })
  try {
    const audio = await getAudioFile(meta, tempDir, config)
    // faster-whisper decodes m4s through PyAV, so no external ffmpeg binary is required.
    const out = join(tempDir, 'transcript.json')
    const python = config.asrPython || 'python'
    try {
      const pyArgs = [SCRIPT, '--input', audio, '--output', out, '--model', String(config.asrModel || 'small'), '--device', String(config.asrDevice || 'cpu')]
      if (Number(maxSeconds) > 0) pyArgs.push('--max-seconds', String(Number(maxSeconds)))
      if (existsSync(CUDA_DIR)) pyArgs.push('--cuda-dir', CUDA_DIR)
      await execFileP(python, pyArgs, { timeout: Number(config.transcribeTimeoutMs || 1800000), windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
    } catch (e) {
      const detail = String(e.stderr || e.stdout || e.message || e).slice(-500)
      throw new Error('本地语音转写失败：' + detail.replace(/\s+/g, ' '))
    }
    const data = JSON.parse(readFileSync(out, 'utf8'))
    const segments = (data.segments || []).map((s) => ({ from: Number(s.from) || 0, to: Number(s.to) || 0, text: String(s.text || '').trim() })).filter((s) => s.text)
    if (!segments.length) throw new Error('本地语音转写没有识别出讲解')
    return { source: 'asr', segments, note: `本地 faster-whisper ${config.asrModel || 'small'} 转写（${data.device || 'cpu'}）` }
  } finally {
    if (!config.saveAudioDebug) { try { rmSync(tempDir, { recursive: true, force: true }) } catch {} }
  }
}
