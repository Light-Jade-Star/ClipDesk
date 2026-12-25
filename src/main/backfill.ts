import fs from 'node:fs'
import { getDatabase } from './db'
import { formatLocalIso } from './timeFormat'

/**
 * 回填 recorded_at：只处理当前为 NULL 的记录，从文件 mtime 生成本地时区 ISO8601。
 */
export function backfillRecordedAt(): { updated: number; failed: number } {
  const db = getDatabase()
  const rows = db
    .prepare('SELECT id, path FROM clips WHERE recorded_at IS NULL')
    .all() as { id: number; path: string }[]
  const update = db.prepare('UPDATE clips SET recorded_at = ? WHERE id = ?')

  let updated = 0
  let failed = 0

  for (const row of rows) {
    try {
      const mtime = fs.statSync(row.path).mtime
      update.run(formatLocalIso(mtime), row.id)
      updated++
    } catch {
      failed++
    }
  }

  return { updated, failed }
}
