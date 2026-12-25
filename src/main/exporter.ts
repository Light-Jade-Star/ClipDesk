import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { getDatabase } from './db'
import { EXPORTS_DIR, getFfmpegPath } from './paths'

export interface ExportResult {
  success: boolean
  outputPath?: string
  error?: string
}

function escapeShellSingleQuote(value: string): string {
  return value.replace(/'/g, "''")
}

function formatSeconds(value: number): string {
  return value.toFixed(2)
}

export function exportClip(
  clipId: number,
  inSeconds: number,
  outSeconds: number,
): Promise<ExportResult> {
  const db = getDatabase()
  const clip = db
    .prepare('SELECT path, filename FROM clips WHERE id = ?')
    .get(clipId) as { path: string; filename: string } | undefined

  if (!clip) {
    return Promise.resolve({ success: false, error: '片段不存在' })
  }

  const duration = Math.max(0, outSeconds - inSeconds)
  if (duration <= 0) {
    return Promise.resolve({ success: false, error: '出点必须在入点之后' })
  }

  fs.mkdirSync(EXPORTS_DIR, { recursive: true })

  const baseName = path.basename(clip.filename, path.extname(clip.filename))
  const inStr = formatSeconds(inSeconds)
  const outStr = formatSeconds(outSeconds)
  const durationStr = formatSeconds(duration)

  let finalPath = path.join(EXPORTS_DIR, `${baseName}_${inStr}_${outStr}.mp4`)
  let counter = 2
  while (fs.existsSync(finalPath)) {
    finalPath = path.join(EXPORTS_DIR, `${baseName}_${inStr}_${outStr}_${counter}.mp4`)
    counter++
  }

  const args = [
    '-y',
    '-ss', inStr,
    '-i', clip.path,
    '-t', durationStr,
    '-c', 'copy',
    finalPath,
  ]

  return new Promise((resolve) => {
    const proc = spawn(getFfmpegPath(), args, { windowsHide: true })
    let stderr = ''

    proc.stderr?.on('data', (chunk) => {
      stderr += chunk.toString()
    })

    proc.on('error', (err) => resolve({ success: false, error: err.message }))

    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(finalPath)) {
        copyToClipboard(finalPath)
          .then(() => resolve({ success: true, outputPath: finalPath }))
          .catch((err) =>
            resolve({ success: true, outputPath: finalPath, error: `剪贴板失败：${err.message}` }),
          )
      } else {
        const lines = stderr
          .split('\n')
          .filter((line) => line.trim() !== '')
          .slice(-2)
        resolve({ success: false, error: lines.join(' | ') || `ffmpeg 退出码 ${code}` })
      }
    })
  })
}

function copyToClipboard(filePath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const escaped = escapeShellSingleQuote(filePath)
    const command = `Set-Clipboard -LiteralPath '${escaped}'`
    const proc = spawn('powershell.exe', ['-NoProfile', '-Command', command], {
      windowsHide: true,
    })

    proc.on('error', reject)
    proc.on('close', (code) => {
      if (code === 0) {
        resolve()
      } else {
        reject(new Error(`Set-Clipboard 退出码 ${code}`))
      }
    })
  })
}
