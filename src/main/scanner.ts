import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { getDatabase } from './db'
import { WORK_DIR, getFfmpegPath } from './paths'
import { formatLocalIso } from './timeFormat'
import { backfillRecordedAt } from './backfill'
import type { ScanProgress, ScanResult } from '../shared/scan'

const SUPPORTED_EXTENSIONS = new Set(['.mp4', '.mkv', '.flv', '.mov', '.ts'])
const MAX_CONCURRENT = 4
const ERROR_LOG_PATH = path.join(WORK_DIR, 'scan_errors.log')

interface ClipMetadata {
  durationMs: number | null
  width: number | null
  height: number | null
}

async function collectFiles(dir: string): Promise<string[]> {
  const files: string[] = []

  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return files
  }

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...await collectFiles(fullPath))
    } else if (entry.isFile() && SUPPORTED_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      files.push(fullPath)
    }
  }

  return files
}

function parseFfmpegOutput(stderr: string): ClipMetadata {
  const metadata: ClipMetadata = { durationMs: null, width: null, height: null }

  const durationMatch = /Duration:\s*(\d+):(\d{2}):(\d{2})\.(\d+)/.exec(stderr)
  if (durationMatch) {
    const hours = Number(durationMatch[1])
    const minutes = Number(durationMatch[2])
    const seconds = Number(durationMatch[3])
    const fraction = Number(durationMatch[4]) / 100
    metadata.durationMs = Math.round((hours * 3600 + minutes * 60 + seconds + fraction) * 1000)
  }

  const videoMatch = /Video:[^\n]*?(\d{2,5})x(\d{2,5})/.exec(stderr)
  if (videoMatch) {
    metadata.width = Number(videoMatch[1])
    metadata.height = Number(videoMatch[2])
  }

  if (metadata.durationMs === null && (metadata.width === null || metadata.height === null)) {
    throw new Error('ffmpeg 未解析到视频元数据')
  }

  return metadata
}

function probeWithFfmpeg(file: string): Promise<ClipMetadata> {
  return new Promise((resolve, reject) => {
    const proc = spawn(getFfmpegPath(), ['-i', file], { windowsHide: true })
    let stderr = ''

    proc.stderr?.on('data', (chunk) => {
      stderr += chunk.toString()
    })

    proc.on('error', reject)
    proc.on('close', () => {
      try {
        resolve(parseFfmpegOutput(stderr))
      } catch (err) {
        reject(err)
      }
    })
  })
}

async function logScanError(file: string, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error)
  const line = `${new Date().toISOString()}\t${file}\t${message}\n`
  try {
    await fs.appendFile(ERROR_LOG_PATH, line, 'utf8')
  } catch {
    // 日志写入失败不应中断扫描。
  }
}

export async function scanDirectory(
  folder: string,
  onProgress: (progress: ScanProgress) => void,
): Promise<ScanResult> {
  const db = getDatabase()
  const files = await collectFiles(folder)
  const total = files.length

  const existingPaths = new Set(
    (db.prepare('SELECT path FROM clips').all() as { path: string }[]).map((row) => row.path),
  )

  const result: ScanResult = {
    total,
    scanned: 0,
    inserted: 0,
    skipped: 0,
    failed: 0,
    insertedIds: [],
  }

  const insertClip = db.prepare(`
    INSERT INTO clips (
      path, filename, size_bytes, duration_ms, width, height, recorded_at, created_at
    ) VALUES (
      @path, @filename, @size_bytes, @duration_ms, @width, @height, @recorded_at, @created_at
    )
  `)

  let cursor = 0

  async function worker(): Promise<void> {
    while (cursor < files.length) {
      const file = files[cursor++]

      try {
        if (existingPaths.has(file)) {
          result.skipped++
        } else {
          const metadata = await probeWithFfmpeg(file)
          const stat = await fs.stat(file)
          const info = insertClip.run({
            path: file,
            filename: path.basename(file),
            size_bytes: stat.size,
            duration_ms: metadata.durationMs,
            width: metadata.width,
            height: metadata.height,
            recorded_at: formatLocalIso(stat.mtime),
            created_at: new Date().toISOString(),
          }) as { lastInsertRowid: number | bigint }
          existingPaths.add(file)
          result.inserted++
          result.insertedIds.push(Number(info.lastInsertRowid))
        }
      } catch (error) {
        result.failed++
        await logScanError(file, error)
      }

      result.scanned++
      onProgress({ scanned: result.scanned, total })
    }
  }

  const workers = Array.from({ length: Math.min(MAX_CONCURRENT, files.length) }, worker)
  await Promise.all(workers)

  // 扫描完成后回填全库仍为 NULL 的 recorded_at（兼容历史数据或扫描时失败的片段）。
  backfillRecordedAt()

  return result
}
