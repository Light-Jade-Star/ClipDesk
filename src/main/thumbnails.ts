import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { getDatabase } from './db'
import { THUMBS_DIR, WORK_DIR, getFfmpegPath } from './paths'
import type { ThumbProgress, ThumbResult } from '../shared/thumbs'

const ERROR_LOG_PATH = path.join(WORK_DIR, 'thumb_errors.log')
const MAX_CONCURRENT = 4
const FFMPEG_TIMEOUT_MS = 60_000

interface ClipRow {
  id: number
  path: string
  duration_ms: number | null
  thumb_path: string | null
}

function seekSeconds(durationMs: number | null): number {
  if (durationMs === null || Number.isNaN(durationMs)) {
    return 1.5
  }

  const durationSec = durationMs / 1000
  if (durationSec < 2) {
    return Math.min(1.5, durationSec * 0.6)
  }
  return 1.5
}

function thumbPathFor(id: number): string {
  return path.join(THUMBS_DIR, `${id}.jpg`)
}

async function fileExists(target: string): Promise<boolean> {
  try {
    await fs.promises.access(target)
    return true
  } catch {
    return false
  }
}

async function removeQuietly(target: string): Promise<void> {
  try {
    await fs.promises.rm(target, { force: true })
  } catch {
    // 清理失败不影响主流程。
  }
}

async function logThumbError(file: string, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error)
  const line = `${new Date().toISOString()}\t${file}\t${message}\n`
  try {
    await fs.promises.appendFile(ERROR_LOG_PATH, line, 'utf8')
  } catch {
    // 日志写入失败不应中断缩略图生成。
  }
}

function runFfmpeg(args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(getFfmpegPath(), ['-nostdin', ...args], { windowsHide: true })
    let stderr = ''
    let settled = false

    proc.stderr?.on('data', (chunk) => {
      stderr += chunk.toString()
    })

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        proc.kill('SIGKILL')
        reject(new Error(`ffmpeg 超时（${FFMPEG_TIMEOUT_MS / 1000}s）：${stderr.slice(-500)}`))
      }
    }, FFMPEG_TIMEOUT_MS)

    proc.on('error', (err) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(err)
      }
    })

    proc.on('close', (code) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        resolve({ code: code ?? -1, stderr })
      }
    })
  })
}

async function generateOne(clip: ClipRow): Promise<'generated' | 'skipped' | 'failed'> {
  if (clip.thumb_path && (await fileExists(clip.thumb_path))) {
    return 'skipped'
  }

  const outPath = thumbPathFor(clip.id)
  const seek = seekSeconds(clip.duration_ms)

  try {
    const { code, stderr } = await runFfmpeg([
      '-y',
      '-ss', String(seek),
      '-i', clip.path,
      '-frames:v', '1',
      '-vf', 'scale=320:-2',
      '-q:v', '3',
      outPath,
    ])

    if (code === 0 && (await fileExists(outPath))) {
      const db = getDatabase()
      db.prepare('UPDATE clips SET thumb_path = ? WHERE id = ?').run(outPath, clip.id)
      return 'generated'
    }

    await removeQuietly(outPath)
    await logThumbError(clip.path, new Error(`ffmpeg 退出码 ${code}：${stderr.slice(-500)}`))
    return 'failed'
  } catch (error) {
    await removeQuietly(outPath)
    await logThumbError(clip.path, error)
    return 'failed'
  }
}

export async function generateThumbnails(
  onProgress: (progress: ThumbProgress) => void,
): Promise<ThumbResult> {
  fs.mkdirSync(THUMBS_DIR, { recursive: true })

  const db = getDatabase()
  const clips = db.prepare('SELECT id, path, duration_ms, thumb_path FROM clips').all() as ClipRow[]
  const total = clips.length

  const result: ThumbResult = {
    total,
    done: 0,
    generated: 0,
    skipped: 0,
    failed: 0,
  }

  let cursor = 0

  async function worker(): Promise<void> {
    while (cursor < clips.length) {
      const clip = clips[cursor++]
      const status = await generateOne(clip)

      if (status === 'generated') {
        result.generated++
      } else if (status === 'skipped') {
        result.skipped++
      } else {
        result.failed++
      }

      result.done++
      onProgress({ done: result.done, total })
    }
  }

  const workers = Array.from({ length: Math.min(MAX_CONCURRENT, clips.length) }, worker)
  await Promise.all(workers)

  return result
}

export async function generateThumbnailsForClips(
  clipIds: number[],
  onProgress: (progress: ThumbProgress) => void,
): Promise<ThumbResult> {
  fs.mkdirSync(THUMBS_DIR, { recursive: true })

  const db = getDatabase()
  const placeholders = clipIds.map(() => '?').join(',')
  const clips = db
    .prepare(`SELECT id, path, duration_ms, thumb_path FROM clips WHERE id IN (${placeholders})`)
    .all(...clipIds) as ClipRow[]
  const total = clips.length

  const result: ThumbResult = {
    total,
    done: 0,
    generated: 0,
    skipped: 0,
    failed: 0,
  }

  let cursor = 0

  async function worker(): Promise<void> {
    while (cursor < clips.length) {
      const clip = clips[cursor++]
      const status = await generateOne(clip)

      if (status === 'generated') {
        result.generated++
      } else if (status === 'skipped') {
        result.skipped++
      } else {
        result.failed++
      }

      result.done++
      onProgress({ done: result.done, total })
    }
  }

  const workers = Array.from({ length: Math.min(MAX_CONCURRENT, clips.length) }, worker)
  await Promise.all(workers)

  return result
}
